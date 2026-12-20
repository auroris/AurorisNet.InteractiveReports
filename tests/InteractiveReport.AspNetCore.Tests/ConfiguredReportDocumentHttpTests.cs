using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using InteractiveReport.Core.Definitions;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.SavedReports;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace InteractiveReport.AspNetCore.Tests;

public sealed class ConfiguredReportDocumentHttpTests : IAsyncLifetime
{
    private const string ReportName = "orders";
    private const string Identity = "file-doc-admin";
    private string _tempRoot = "";
    private string _defaultPath = "";
    private readonly CapturingLogger _logger = new();
    private WebApplication? _app;
    private HttpClient _client = null!;
    private long _reportId;

    public async ValueTask InitializeAsync()
    {
        _tempRoot = Directory.CreateTempSubdirectory("interactive-report-documents-").FullName;
        var documentDirectory = Path.Combine(_tempRoot, "ReportDocuments");
        Directory.CreateDirectory(documentDirectory);
        _defaultPath = Path.Combine(documentDirectory, "orders.default.json");
        await File.WriteAllTextAsync(_defaultPath, """
            {
              "title": "Committed Default",
              "default": true,
              "state": {
                "activeTable": "base",
                "tables": {
                  "base": {
                    "from": "definition",
                    "composables": [
                      { "kind": "select", "columns": [ "LABEL" ] },
                      { "kind": "sort", "sorts": [ { "col": "ID", "dir": "desc" } ] }
                    ]
                  }
                }
              }
            }
            """);
        await File.WriteAllTextAsync(Path.Combine(documentDirectory, "orders.regional.json"), """
            {
              "title": "Regional View",
              "state": {
                "activeTable": "regional",
                "tables": {
                  "regional": {
                    "from": "definition",
                    "composables": [
                      { "kind": "select", "columns": [ "ID", "LABEL" ] },
                      { "kind": "filter", "filters": [ { "expr": "ID = 1" } ] }
                    ]
                  }
                }
              }
            }
            """);

        var dataPath = Path.Combine(_tempRoot, "data.db");
        var connectionString = $"Data Source={dataPath};Pooling=False";
        await using (var connection = new SqliteConnection(connectionString))
        {
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = """
                CREATE TABLE ORDERS (ID INTEGER PRIMARY KEY, LABEL TEXT NOT NULL);
                INSERT INTO ORDERS (ID, LABEL) VALUES (1, 'first'), (2, 'second');
                """;
            await command.ExecuteNonQueryAsync();
        }

        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ContentRootPath = _tempRoot,
            EnvironmentName = Environments.Development,
        });
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["InteractiveReport:WhoamiEnabled"] = "true",
            ["InteractiveReport:Administrators:0"] = Identity,
            [$"InteractiveReport:Reports:{ReportName}:Connection"] = "Data",
            [$"InteractiveReport:Reports:{ReportName}:Dialect"] = "Sqlite",
            [$"InteractiveReport:Reports:{ReportName}:Sql"] = "SELECT ID, LABEL FROM ORDERS",
            [$"InteractiveReport:Reports:{ReportName}:Authorization:AllowAnonymous"] = "true",
            // This is the synthetic default when no configured file is flagged as default.
            [$"InteractiveReport:Reports:{ReportName}:DefaultState:Search"] = "inline default",
            [$"InteractiveReport:Reports:{ReportName}:DocumentFiles:0"] = "ReportDocuments/orders.default.json",
            [$"InteractiveReport:Reports:{ReportName}:DocumentFiles:1"] = "ReportDocuments/orders.regional.json",
            ["InteractiveReport:SavedReports:Connection"] = "Data",
        });
        builder.Services
            .AddInteractiveReports(builder.Configuration)
            .UseLogger(_logger)
            .AddConnection("Data", _ => new SqliteConnection(connectionString));

        _app = builder.Build();
        _app.Use(async (context, next) =>
        {
            context.User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, Identity)],
                authenticationType: "ConfiguredDocumentTest"));
            await next();
        });
        _app.MapInteractiveReportJson("/api/reports");
        await _app.StartAsync();

        var address = _app.Services.GetRequiredService<IServer>()
            .Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        _client = new HttpClient { BaseAddress = new Uri(address) };
        _reportId = await ReportDocumentTestIds.Default(_app.Services, ReportName);
    }

    public async ValueTask DisposeAsync()
    {
        _client?.Dispose();
        if (_app is not null)
        {
            await _app.StopAsync();
            await _app.DisposeAsync();
        }
        SqliteConnection.ClearAllPools();
        if (Directory.Exists(_tempRoot)) Directory.Delete(_tempRoot, recursive: true);
    }

    [Fact]
    public async Task Calendar_range_is_stripped_from_created_updated_imported_and_loaded_states()
    {
        var ct = TestContext.Current.CancellationToken;
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        var calendar = new TableComposable { Kind = "calendar", Start = "ir1", Title = "LABEL" };
        var state = new ReportState
        {
            Search = "", ActiveTable = "events", Range = new() { From = "bad", To = "bad" },
            Tables = new() { ["events"] = new() { From = "definition", Composables = [
                calendar, new TableComposable { Kind = "compute", Computed = [
                    new() { Id = "ir1", Expr = "TO_DATE('2026-01-01') + ID" },
                ] },
            ] } },
        };
        using var saved = await _client.PostAsJsonAsync($"/api/reports/{ReportName}/saved", new { title = "Calendar", state }, ct);
        Assert.Equal(HttpStatusCode.Created, saved.StatusCode);
        var id = (await ReadJson(saved)).GetProperty("id").GetInt64();
        var stored = await store.Get(id, ct);
        Assert.DoesNotContain("\"range\"", stored!.StateJson);

        calendar.Layout = "list";
        using var updated = await _client.PutAsJsonAsync($"/api/reports/{id}", new { state }, ct);
        Assert.Equal(HttpStatusCode.OK, updated.StatusCode);
        stored = await store.Get(id, ct);
        Assert.DoesNotContain("\"range\"", stored!.StateJson);
        Assert.Contains("\"layout\":\"list\"", stored.StateJson);

        using var imported = await _client.PostAsJsonAsync($"/api/reports/admin/{ReportName}/documents",
            new { title = "Imported calendar", state }, ct);
        Assert.Equal(HttpStatusCode.Created, imported.StatusCode);
        var importedId = (await ReadJson(imported)).GetProperty("id").GetInt64();
        Assert.DoesNotContain("\"range\"", (await store.Get(importedId, ct))!.StateJson);

        // An existing record may already contain a stale request range.
        Assert.True(await store.Update(stored with { StateJson = JsonSerializer.Serialize(state, IrJson.Options) }, stored, ct));
        var loaded = (await GetJson($"/api/reports/{ReportName}/{id}")).GetProperty("result");
        Assert.Equal(2, loaded.GetProperty("rows").GetArrayLength());
        Assert.False(loaded.GetProperty("document").TryGetProperty("range", out _));
        var exported = await GetJson($"/api/reports/admin/saved/{id}/document");
        Assert.False(exported.GetProperty("state").TryGetProperty("range", out _));
        using var renamed = await _client.PutAsJsonAsync($"/api/reports/{id}", new { title = "Renamed calendar" }, ct);
        Assert.Equal(HttpStatusCode.OK, renamed.StatusCode);
        Assert.DoesNotContain("\"range\"", (await store.Get(id, ct))!.StateJson);
    }

    [Fact]
    public async Task Configured_calendar_range_stays_out_of_the_cached_file_and_its_hydrated_view()
    {
        var ct = TestContext.Current.CancellationToken;
        await File.WriteAllTextAsync(_defaultPath, """
            { "title": "Committed Default", "default": true, "state": {
                "search": "", "activeTable": "events", "range": { "from": "bad", "to": "bad" },
                "tables": { "events": { "from": "definition", "composables": [
                    { "kind": "calendar", "start": "ir1", "title": "LABEL" },
                    { "kind": "compute", "computed": [{ "id": "ir1", "expr": "TO_DATE('2026-01-01') + ID" }] }
                ] } }
            } }
            """, ct);
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        await store.Delete(_reportId, ct);
        await _app.Services.GetRequiredService<ConfiguredReportDocumentSynchronizer>().EnsureSynced(ct);
        var identity = await store.FindDefault(ReportName, ct);
        Assert.NotNull(identity);
        Assert.Null(identity.StateJson);
        var file = _app.Services.GetRequiredService<ConfiguredReportDocumentStore>().Find(ReportName, identity.SourceFile!);
        Assert.Null(file!.State.Range);
        Assert.DoesNotContain("\"range\"", file.StateJson);
        var loaded = (await GetJson($"/api/reports/{ReportName}/{identity.Id}")).GetProperty("result");
        Assert.False(loaded.GetProperty("document").TryGetProperty("range", out _));
        Assert.Equal(2, loaded.GetProperty("rows").GetArrayLength());
    }

    [Fact]
    public async Task A_configured_file_default_supersedes_the_synthetic_default()
    {
        var persisted = await _app!.Services.GetRequiredService<ISavedReportStore>()
            .FindDefault(ReportName, TestContext.Current.CancellationToken);
        Assert.NotNull(persisted);
        Assert.Equal(_reportId, persisted.Id);
        Assert.Equal("Committed Default", persisted.Title);
        Assert.Equal(SavedReportOrigin.Configured, persisted.Origin);
        Assert.Equal("ReportDocuments/orders.default.json", persisted.SourceFile);
        Assert.Null(persisted.StateJson);
    }

    [Fact]
    public async Task Root_catalogue_lists_configurations_without_reconciling_documents()
    {
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        var regional = await store.FindConfiguredFile(ReportName, "ReportDocuments/orders.regional.json", TestContext.Current.CancellationToken);
        Assert.NotNull(regional);
        await store.Delete(regional.Id, TestContext.Current.CancellationToken);

        var catalogue = await GetJson("/api/reports");

        var configuration = Assert.Single(catalogue.EnumerateArray());
        Assert.Equal(ReportName, configuration.GetProperty("name").GetString());
        Assert.Equal("Orders", configuration.GetProperty("title").GetString());
        Assert.False(configuration.TryGetProperty("id", out _));
        Assert.Null(await store.FindConfiguredFile(ReportName, "ReportDocuments/orders.regional.json", TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Family_listing_remains_empty_until_configured_documents_are_explicitly_synchronized()
    {
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        foreach (var report in await store.ListFamily(ReportName, TestContext.Current.CancellationToken))
            await store.Delete(report.Id, TestContext.Current.CancellationToken);

        var listed = await GetJson($"/api/reports/{ReportName}");
        Assert.Equal(0, listed.GetArrayLength());
        Assert.Empty(await store.ListFamily(ReportName, TestContext.Current.CancellationToken));
        await _app.Services.GetRequiredService<ConfiguredReportDocumentSynchronizer>().EnsureSynced(TestContext.Current.CancellationToken);
        listed = await GetJson($"/api/reports/{ReportName}");
        Assert.Equal(2, listed.GetArrayLength());
        Assert.All(listed.EnumerateArray(), report =>
            Assert.True(report.GetProperty("id").GetInt64() > 0));
        Assert.Single(listed.EnumerateArray(), report =>
            report.GetProperty("isDefault").GetBoolean());
    }

    [Fact]
    public async Task Loading_an_id_through_a_different_family_returns_404()
    {
        using var response = await _client.GetAsync($"/api/reports/{SavedReportsListingDefinition.Name}/{_reportId}", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Saving_an_oversized_document_returns_payload_too_large()
    {
        using var content = JsonContent.Create(new { title = new string('a', 1024 * 1024) });
        using var response = await _client.PostAsync($"/api/reports/{ReportName}/saved", content, TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
    }

    [Fact]
    public async Task A_configured_default_cannot_be_replaced_through_the_api()
    {
        using var saveResponse = await _client.PostAsync($"/api/reports/{ReportName}/saved", JsonContent.Create(new { title = "Candidate", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, saveResponse.StatusCode);
        var id = (await ReadJson(saveResponse)).GetProperty("id").GetInt64();

        using var replace = await _client.PutAsJsonAsync($"/api/reports/{id}", new { isDefault = true }, cancellationToken: TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Conflict, replace.StatusCode);
        Assert.Equal(
            InteractiveReportErrorCodes.ConfiguredDefaultControlled,
            (await ReadJson(replace)).GetProperty("code").GetString());
        Assert.Equal(_reportId, (await _app!.Services.GetRequiredService<ISavedReportStore>()
            .FindDefault(ReportName, TestContext.Current.CancellationToken))?.Id);
    }

    [Fact]
    public async Task Configured_alternatives_are_global_read_only_and_database_reports_remain_editable()
    {
        using var saveResponse = await _client.PostAsync($"/api/reports/{ReportName}/saved", JsonContent.Create(new { title = "Editable", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, saveResponse.StatusCode);
        var saved = await ReadJson(saveResponse);
        Assert.False(saved.GetProperty("isReadOnly").GetBoolean());

        var visible = await GetJson($"/api/reports/{ReportName}");
        Assert.All(visible.EnumerateArray(), summary =>
            Assert.False(summary.TryGetProperty("owner", out _)));
        var configured = visible.EnumerateArray()
            .Single(summary => summary.GetProperty("title").GetString() == "Regional View");
        Assert.True(configured.GetProperty("isGlobal").GetBoolean());
        Assert.True(configured.GetProperty("isReadOnly").GetBoolean());
        Assert.False(configured.GetProperty("mine").GetBoolean());
        var configuredDefault = visible.EnumerateArray()
            .Single(summary => summary.GetProperty("title").GetString() == "Committed Default");
        Assert.True(configuredDefault.GetProperty("isDefault").GetBoolean());
        Assert.Equal(3, visible.GetArrayLength());

        var id = configured.GetProperty("id").GetInt64();
        var loaded = await GetJson($"/api/reports/{ReportName}/{id}");
        Assert.True(loaded.GetProperty("summary").GetProperty("isReadOnly").GetBoolean());
        Assert.Equal("ID = 1", loaded.GetProperty("result").GetProperty("document").GetProperty("tables")
            .GetProperty("regional").GetProperty("composables")[1]
            .GetProperty("filters")[0].GetProperty("expr").GetString());

        // The caller is an administrator, so the refusal is the document's origin, not a denial.
        using var update = await _client.PutAsJsonAsync($"/api/reports/{id}", new { title = "Changed", state = new { v = 3 } }, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, update.StatusCode);
        Assert.Equal(InteractiveReportErrorCodes.ConfiguredReportReadOnly, (await ReadJson(update)).GetProperty("code").GetString());
        using var delete = await _client.DeleteAsync($"/api/reports/{id}", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, delete.StatusCode);
        Assert.Equal(InteractiveReportErrorCodes.ConfiguredReportReadOnly, (await ReadJson(delete)).GetProperty("code").GetString());
        Assert.True(File.Exists(_defaultPath));
    }

    [Fact]
    public async Task Public_and_private_name_collisions_remain_distinguishable_by_scope()
    {
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        await store.Create(new SavedReport
        {
            Id = 0,
            ReportName = ReportName,
            Title = "regional view",
            Owner = Identity,
            StateJson = "{\"v\":3,\"search\":\"database\"}",
        }, TestContext.Current.CancellationToken);

        var visible = await GetJson($"/api/reports/{ReportName}");
        var matching = visible.EnumerateArray()
            .Where(summary => string.Equals(
                summary.GetProperty("title").GetString(), "Regional View", StringComparison.OrdinalIgnoreCase))
            .ToArray();
        Assert.Equal(2, matching.Length);
        Assert.Contains(matching, summary => summary.GetProperty("isReadOnly").GetBoolean());
        Assert.Contains(matching, summary => summary.GetProperty("mine").GetBoolean());

        using var collision = await _client.PostAsync($"/api/reports/{ReportName}/saved", JsonContent.Create(new { title = "REGIONAL VIEW", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Conflict, collision.StatusCode);
        // Both rows hold the title; the caller is told about the configured one, which no rename of theirs can move.
        Assert.Equal(InteractiveReportErrorCodes.ConfiguredReportTitleConflict, (await ReadJson(collision)).GetProperty("code").GetString());

        var admin = await GetAdminRows();
        Assert.Equal(2, admin.Count(row => string.Equals(
            row.GetProperty("TITLE").GetString(), "Regional View", StringComparison.OrdinalIgnoreCase)));
        var privateRow = admin.Single(row =>
            row.GetProperty("TITLE").GetString() == "regional view");
        Assert.Equal("Private", privateRow.GetProperty("SCOPE").GetString());
        Assert.Equal(JsonValueKind.Null, privateRow.GetProperty("ACTION_DEFAULT").ValueKind);
    }

    [Fact]
    public async Task Editing_a_document_file_changes_its_body_but_not_database_metadata()
    {
        var before = await GetAdminRows();
        var regional = before.Single(row => row.GetProperty("TITLE").GetString() == "Regional View");
        var id = regional.GetProperty("ID").GetString()!;

        // Database metadata is the catalogue authority after the identity is created.
        // Editing the file changes the retrieved body, not its stored title.
        var hostile = "Renamed'; DROP TABLE [X] -- View";
        var regionalPath = Path.Combine(_tempRoot, "ReportDocuments", "orders.regional.json");
        await File.WriteAllTextAsync(regionalPath, $$"""
            {
              "title": {{JsonSerializer.Serialize(hostile)}},
              "state": {
                "activeTable": "base",
                "tables": { "base": { "from": "definition", "composables": [] } }
              }
            }
            """, TestContext.Current.CancellationToken);
        File.SetLastWriteTimeUtc(regionalPath, DateTime.UtcNow.AddMinutes(1));

        var after = await GetAdminRows();
        var renamed = Assert.Single(after, row => row.GetProperty("ID").GetString() == id);
        Assert.Equal("Regional View", renamed.GetProperty("TITLE").GetString());
        Assert.Equal("Read only", renamed.GetProperty("SCOPE").GetString());

        var loaded = await GetJson($"/api/reports/{ReportName}/{id}");
        Assert.Equal("base", loaded.GetProperty("result").GetProperty("document").GetProperty("activeTable").GetString());

        // The synced row still refuses mutation and still serves the new state.
        using var update = await _client.PutAsJsonAsync($"/api/reports/{id}", new { title = "Takeover", state = new { v = 3 } }, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, update.StatusCode);
        Assert.Equal(InteractiveReportErrorCodes.ConfiguredReportReadOnly, (await ReadJson(update)).GetProperty("code").GetString());
    }

    [Fact]
    public async Task Database_saved_report_titles_are_unique_and_updates_keep_their_own_title()
    {
        using var firstResponse = await _client.PostAsync($"/api/reports/{ReportName}/saved", JsonContent.Create(new { title = "Customer Totals", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, firstResponse.StatusCode);
        var first = await ReadJson(firstResponse);

        using var duplicate = await _client.PostAsync($"/api/reports/{ReportName}/saved", JsonContent.Create(new { title = "customer totals", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Conflict, duplicate.StatusCode);
        Assert.Equal(InteractiveReportErrorCodes.SavedReportTitleConflict, (await ReadJson(duplicate)).GetProperty("code").GetString());

        using var duplicateImport = await _client.PostAsync($"/api/reports/admin/{ReportName}/documents", JsonContent.Create(new { title = "CUSTOMER TOTALS", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Conflict, duplicateImport.StatusCode);

        using var sameTitleUpdate = await _client.PutAsJsonAsync($"/api/reports/{first.GetProperty("id").GetInt64()}", new { title = "CUSTOMER TOTALS", state = new { v = 3, search = "updated" } }, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, sameTitleUpdate.StatusCode);

        using var secondResponse = await _client.PostAsync($"/api/reports/{ReportName}/saved", JsonContent.Create(new { title = "Other", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        var second = await ReadJson(secondResponse);
        using var collidingRename = await _client.PutAsJsonAsync($"/api/reports/{second.GetProperty("id").GetInt64()}", new { title = "Customer Totals" }, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Conflict, collidingRename.StatusCode);
    }

    [Fact]
    public async Task Administrator_can_download_a_canonical_configured_report_document()
    {
        var admin = await GetAdminRows();
        var configured = admin.Single(row => row.GetProperty("TITLE").GetString() == "Regional View");

        using var response = await _client.GetAsync($"/api/reports/admin/saved/{configured.GetProperty("ID").GetString()}/document", TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());
        Assert.Equal("application/json", response.Content.Headers.ContentType?.MediaType);
        Assert.EndsWith(".json", response.Content.Headers.ContentDisposition?.FileName?.Trim('"'));
        var document = await ReadJson(response);
        Assert.Equal("Regional View", document.GetProperty("title").GetString());
        Assert.False(document.GetProperty("default").GetBoolean());
        Assert.False(document.TryGetProperty("owner", out _));
        Assert.Equal("ID = 1", document.GetProperty("state").GetProperty("tables")
            .GetProperty("regional").GetProperty("composables")[1]
            .GetProperty("filters")[0].GetProperty("expr").GetString());
    }

    [Fact]
    public async Task Administrator_upload_validates_then_imports_a_report_document()
    {
        using var invalidResponse = await _client.PostAsync($"/api/reports/admin/{ReportName}/documents", JsonContent.Create(new
            {
                title = "Broken Candidate",
                state = new
                {
                    activeTable = "broken",
                    tables = new
                    {
                        broken = new
                        {
                            @from = "definition",
                            composables = new object[]
                            {
                                new { kind = "filter", filters = new[] { new { expr = "ID +" } } },
                            },
                        },
                    },
                },
            }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.BadRequest, invalidResponse.StatusCode);
        var invalid = await ReadJson(invalidResponse);
        Assert.Equal("IR-1201", invalid.GetProperty("code").GetString());
        Assert.Equal("Report state failed validation", invalid.GetProperty("title").GetString());
        Assert.Equal(
            "One or more report settings are invalid.",
            invalid.GetProperty("description").GetString());
        Assert.Contains("tables.broken", invalid.GetProperty("details").GetString());
        Assert.False(invalid.TryGetProperty("errors", out _));

        var title = $"Uploaded {Guid.NewGuid():N}";
        using var uploadResponse = await _client.PostAsync($"/api/reports/admin/{ReportName}/documents", JsonContent.Create(new
            {
                title,
                @default = true,
                state = new
                {
                    activeTable = "uploaded",
                    tables = new
                    {
                        uploaded = new
                        {
                            @from = "definition",
                            composables = new object[]
                            {
                                new { kind = "select", columns = new[] { "ID", "LABEL" } },
                                new { kind = "filter", filters = new[] { new { expr = "ID = 2" } } },
                            },
                        },
                    },
                },
            }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, uploadResponse.StatusCode);
        var imported = await ReadJson(uploadResponse);
        Assert.Equal(title, imported.GetProperty("title").GetString());
        Assert.False(imported.TryGetProperty("owner", out _));
        Assert.False(imported.GetProperty("isGlobal").GetBoolean());
        Assert.False(imported.GetProperty("isDefault").GetBoolean());

        var id = imported.GetProperty("id").GetInt64();
        var stored = await _app!.Services.GetRequiredService<ISavedReportStore>().Get(id, TestContext.Current.CancellationToken);
        Assert.NotNull(stored);
        Assert.Equal(Identity, stored.Owner);
        Assert.DoesNotContain("owner", stored.StateJson, StringComparison.OrdinalIgnoreCase);
        var loaded = await GetJson($"/api/reports/{ReportName}/{id}");
        Assert.False(loaded.GetProperty("summary").TryGetProperty("owner", out _));
        Assert.Equal("ID = 2", loaded.GetProperty("result").GetProperty("document").GetProperty("tables")
            .GetProperty("uploaded").GetProperty("composables")[1]
            .GetProperty("filters")[0].GetProperty("expr").GetString());

        using var downloadResponse = await _client.GetAsync($"/api/reports/admin/saved/{id}/document", TestContext.Current.CancellationToken);
        var downloaded = await ReadJson(downloadResponse);
        Assert.Equal(title, downloaded.GetProperty("title").GetString());
        Assert.False(downloaded.GetProperty("default").GetBoolean());
        Assert.False(downloaded.TryGetProperty("owner", out _));

        var admin = await GetAdminRows();
        Assert.DoesNotContain(admin, row =>
            row.GetProperty("TITLE").GetString() == "Broken Candidate");
    }

    [Fact]
    public async Task Configured_file_body_is_reloaded_from_disk_under_the_same_id()
    {
        var before = await GetJson($"/api/reports/{ReportName}/{_reportId}");
        Assert.Equal("LABEL", before.GetProperty("result").GetProperty("document").GetProperty("tables")
            .GetProperty("base").GetProperty("composables")[0]
            .GetProperty("columns")[0].GetString());

        await File.WriteAllTextAsync(_defaultPath, """
            {
              "title": "Committed Default",
              "default": true,
              "state": { "v": 3, "search": "changed on disk" }
            }
            """, TestContext.Current.CancellationToken);
        File.SetLastWriteTimeUtc(_defaultPath, DateTime.UtcNow.AddMinutes(2));

        var after = await GetJson($"/api/reports/{ReportName}/{_reportId}");
        Assert.Equal("changed on disk", after.GetProperty("result").GetProperty("document").GetProperty("search").GetString());
        Assert.Equal(_reportId, after.GetProperty("summary").GetProperty("id").GetInt64());
        Assert.Null((await _app!.Services.GetRequiredService<ISavedReportStore>()
            .Get(_reportId, TestContext.Current.CancellationToken))!.StateJson);
    }

    [Fact]
    public async Task Administrator_family_listing_reads_the_complete_database_family_without_synchronizing()
    {
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        var configured = await store.FindConfiguredFile(ReportName, "ReportDocuments/orders.regional.json", TestContext.Current.CancellationToken);
        Assert.NotNull(configured);
        await store.Delete(configured.Id, TestContext.Current.CancellationToken);

        var hiddenPrivate = new SavedReport
        {
            Id = 0,
            ReportName = ReportName,
            Title = "Another owner's private report",
            Owner = "someone-else",
            StateJson = "{\"v\":3}",
            ModifiedUtc = DateTime.UtcNow,
        };
        await store.Create(hiddenPrivate, TestContext.Current.CancellationToken);

        var listed = await GetJson($"/api/reports/{ReportName}");

        Assert.DoesNotContain(listed.EnumerateArray(), report =>
            report.GetProperty("title").GetString() == "Regional View");
        Assert.Contains(listed.EnumerateArray(), report =>
            report.GetProperty("id").GetInt64() == hiddenPrivate.Id);
        Assert.NotNull(await store.Get(hiddenPrivate.Id, TestContext.Current.CancellationToken));
        Assert.Null(await store.FindConfiguredFile(ReportName, "ReportDocuments/orders.regional.json", TestContext.Current.CancellationToken));
        await _app.Services.GetRequiredService<ConfiguredReportDocumentSynchronizer>().EnsureSynced(TestContext.Current.CancellationToken);
        Assert.NotNull(await store.FindConfiguredFile(ReportName, "ReportDocuments/orders.regional.json", TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Missing_configured_file_uses_a_transient_default_without_changing_its_identity()
    {
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        var original = (await store.Get(_reportId, TestContext.Current.CancellationToken))!;
        File.Delete(_defaultPath);

        var family = await GetJson($"/api/reports/{ReportName}");
        Assert.Contains(family.EnumerateArray(), report => report.GetProperty("id").GetInt64() == _reportId);

        using var response = await _client.GetAsync($"/api/reports/{ReportName}/{_reportId}", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var loaded = await ReadJson(response);
        Assert.Equal(JsonValueKind.Null, loaded.GetProperty("summary").ValueKind);
        Assert.Equal("inline default", loaded.GetProperty("result").GetProperty("document").GetProperty("search").GetString());
        Assert.Equal(original, await store.Get(_reportId, TestContext.Current.CancellationToken));
        Assert.Equal(_reportId, (await store.FindDefault(ReportName, TestContext.Current.CancellationToken))!.Id);
    }

    [Fact]
    public async Task Invalid_configured_default_uses_transient_fallback_and_remains_exportable_for_inspection()
    {
        var store = _app!.Services.GetRequiredService<ISavedReportStore>();
        var original = (await store.Get(_reportId, TestContext.Current.CancellationToken))!;
        await File.WriteAllTextAsync(_defaultPath, """
            {
              "title": "Invalid Committed Default",
              "default": true,
              "state": {
                "activeTable": "broken",
                "tables": {
                  "broken": {
                    "from": "definition",
                    "composables": [
                      { "kind": "filter", "filters": [ { "expr": "ID +" } ] }
                    ]
                  }
                }
              }
            }
            """, TestContext.Current.CancellationToken);
        File.SetLastWriteTimeUtc(_defaultPath, DateTime.UtcNow.AddMinutes(3));

        for (var attempt = 0; attempt < 2; attempt++)
        {
            using var response = await _client.GetAsync($"/api/reports/{ReportName}/{_reportId}", TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            var loaded = await ReadJson(response);
            Assert.Equal(JsonValueKind.Null, loaded.GetProperty("summary").ValueKind);
            Assert.Equal("inline default", loaded.GetProperty("result").GetProperty("document").GetProperty("search").GetString());
        }
        using var export = await _client.GetAsync($"/api/reports/admin/saved/{_reportId}/document", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, export.StatusCode);
        var envelope = await ReadJson(export);
        Assert.Equal(original.Title, envelope.GetProperty("title").GetString());
        Assert.Equal("ID +", envelope.GetProperty("state").GetProperty("tables").GetProperty("broken")
            .GetProperty("composables")[0].GetProperty("filters")[0].GetProperty("expr").GetString());
        Assert.Equal(original, await store.Get(_reportId, TestContext.Current.CancellationToken));
        Assert.Equal(_reportId, (await store.FindDefault(ReportName, TestContext.Current.CancellationToken))!.Id);
        Assert.Equal(2, _logger.Events.Count(item => item.Level == LogLevel.Warning
            && item.Message.Contains("could not be hydrated", StringComparison.Ordinal)));
    }
    private async Task<JsonElement[]> GetAdminRows()
    {
        var schema = await GetJson($"/api/reports/{SavedReportsListingDefinition.Name}/schema");
        using var response = await _client.PostAsync(
            $"/api/reports/{SavedReportsListingDefinition.Name}/query",
            JsonContent.Create(schema.GetProperty("defaultState")));
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        var result = await ReadJson(response);
        return result.GetProperty("rows").EnumerateArray().Select(row => row.Clone()).ToArray();
    }

    private async Task<JsonElement> GetJson(string path)
    {
        using var response = await _client.GetAsync(path);
        return await ReadJson(response);
    }

    private static async Task<JsonElement> ReadJson(HttpResponseMessage response)
    {
        await using var stream = await response.Content.ReadAsStreamAsync();
        using var document = await JsonDocument.ParseAsync(stream);
        return document.RootElement.Clone();
    }

    private sealed class CapturingLogger : ILogger
    {
        public ConcurrentQueue<(LogLevel Level, string Message, Exception? Exception)> Events { get; } = new();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(
            LogLevel logLevel,
            EventId eventId,
            TState state,
            Exception? exception,
            Func<TState, Exception?, string> formatter)
            => Events.Enqueue((logLevel, formatter(state, exception), exception));
    }
}
