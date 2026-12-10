using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using InteractiveReport.Core.Model;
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

/// <summary>
/// The feature whitelist over real HTTP: the schema payload always carries the
/// resolved set, download 403s at the file-client endpoint, saved-report creation 403s,
/// and — deliberately — the query endpoint stays feature-blind (§4: presentation
/// tokens are not a data boundary).
/// </summary>
public sealed class FeatureWhitelistHttpTests : IAsyncLifetime
{
    private string _tempRoot = "";
    private WebApplication? _app;
    private HttpClient _client = null!;

    public async ValueTask InitializeAsync()
    {
        _tempRoot = Directory.CreateTempSubdirectory("interactive-report-features-").FullName;
        var dataPath = Path.Combine(_tempRoot, "feature-data.db");
        var connectionString = $"Data Source={dataPath};Pooling=False";

        await using (var connection = new SqliteConnection(connectionString))
        {
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = """
                CREATE TABLE IR_FEATURE_TEST (ID INTEGER PRIMARY KEY, LABEL TEXT NOT NULL);
                INSERT INTO IR_FEATURE_TEST (ID, LABEL) VALUES (1, 'first'), (2, 'second');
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
            ["InteractiveReport:Reports:open:Connection"] = "FeatureData",
            ["InteractiveReport:Reports:open:Dialect"] = "Sqlite",
            ["InteractiveReport:Reports:open:Sql"] = "SELECT * FROM IR_FEATURE_TEST",
            ["InteractiveReport:Reports:open:Authorization:AllowAnonymous"] = "true",
            ["InteractiveReport:Reports:open:MaxCalendarEvents"] = "1",
            ["InteractiveReport:Reports:open:MaxChartSeries"] = "17",
            ["InteractiveReport:Reports:open:Title"] = "Orders <print>",
            ["InteractiveReport:Reports:capped:Connection"] = "FeatureData",
            ["InteractiveReport:Reports:capped:Dialect"] = "Sqlite",
            ["InteractiveReport:Reports:capped:Sql"] = "SELECT * FROM IR_FEATURE_TEST",
            ["InteractiveReport:Reports:capped:Authorization:AllowAnonymous"] = "true",
            ["InteractiveReport:Reports:capped:MaxRows"] = "1",
            ["InteractiveReport:Reports:capped:MaxPageSize"] = "1",
            ["InteractiveReport:Reports:capped:DefaultPageSize"] = "1",
            ["InteractiveReport:Reports:oversized:Connection"] = "FeatureData",
            ["InteractiveReport:Reports:oversized:Dialect"] = "Sqlite",
            ["InteractiveReport:Reports:oversized:Sql"] = "SELECT hex(zeroblob(2100000)) AS PAYLOAD",
            ["InteractiveReport:Reports:oversized:Authorization:AllowAnonymous"] = "true",
            ["InteractiveReport:Reports:locked:Connection"] = "FeatureData",
            ["InteractiveReport:Reports:locked:Dialect"] = "Sqlite",
            ["InteractiveReport:Reports:locked:Sql"] = "SELECT * FROM IR_FEATURE_TEST",
            ["InteractiveReport:Reports:locked:Authorization:AllowAnonymous"] = "true",
            // Mixed casing on purpose: tokens are case-insensitive in config.
            ["InteractiveReport:Reports:locked:Features:0"] = "SEARCH",
            ["InteractiveReport:Reports:locked:Features:1"] = "sort",
            ["InteractiveReport:SavedReports:Connection"] = "FeatureData",
        });

        builder.Services
            .AddInteractiveReports(builder.Configuration)
            .AddConnection("FeatureData", _ => new SqliteConnection(connectionString));
        builder.Services.AddInteractiveReportFileDownload();

        _app = builder.Build();
        _app.Use(async (context, next) =>
        {
            context.User = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, "feature-test-user")],
                authenticationType: "FeatureTest"));
            await next();
        });
        _app.MapInteractiveReportJson("/api/reports");
        _app.MapInteractiveReportFileDownload("/api/download");
        await _app.StartAsync();

        var address = _app.Services.GetRequiredService<IServer>()
            .Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        _client = new HttpClient { BaseAddress = new Uri(address) };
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
        if (Directory.Exists(_tempRoot))
            Directory.Delete(_tempRoot, recursive: true);
    }

    [Theory]
    [InlineData("value", "ID")]
    [InlineData("fn", "sum")]
    public async Task Query_and_save_reject_an_unknown_chart_field_even_with_valid_metrics(string field, string value)
    {
        var ct = TestContext.Current.CancellationToken;
        var shape = new Dictionary<string, object>
        {
            ["kind"] = "chart", ["type"] = "bar", ["label"] = "LABEL",
            ["values"] = new[] { new { id = "ir1", fn = "count" } }, [field] = value,
        };
        var state = new { activeTable = "points", tables = new { points = new { from = "definition", composables = new[] { shape } } } };
        using var query = await _client.PostAsJsonAsync("/api/reports/open/query", state, ct);
        Assert.Equal(HttpStatusCode.BadRequest, query.StatusCode);
        using var save = await _client.PostAsJsonAsync("/api/reports/open/saved", new { title = "Unknown field", state }, ct);
        Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
    }

    [Fact]
    public async Task Query_returns_the_invalid_metric_field_and_message()
    {
        var ct = TestContext.Current.CancellationToken;
        var shape = new { kind = "chart", type = "bar", label = "LABEL", values = new[] { new { id = "ir1", col = "MISSING" } } };
        var state = new { activeTable = "points", tables = new { points = new { from = "definition", composables = new[] { shape } } } };
        using var response = await _client.PostAsJsonAsync("/api/reports/open/query", state, ct);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        Assert.Equal("IR-1201", body.RootElement.GetProperty("code").GetString());
        var messages = body.RootElement.GetProperty("validation").GetProperty("tables.points.composables[0].values[0].col");
        Assert.Equal("unknown chart value column 'MISSING'", Assert.Single(messages.EnumerateArray()).GetString());
    }

    [Fact]
    public async Task Calendar_downloads_use_the_unpaged_limit_and_lists_of_values_ignore_the_range()
    {
        var ct = TestContext.Current.CancellationToken;
        var state = new ReportState
        {
            ActiveTable = "events", Range = new() { From = "2026-01-02", To = "2026-01-03" },
            Tables = new() { ["events"] = new() { From = "definition", Composables = [
                new TableComposable { Kind = " calendar ", Start = "ir1", End = "ir2", Title = "LABEL", Category = "ID" },
                new TableComposable { Kind = "compute", Computed = [
                    new() { Id = "ir1", Expr = "TO_DATE('2026-01-01') + ID" },
                    new() { Id = "ir2", Expr = "ir1 + 1" },
                ] },
                new TableComposable { Kind = "labels", Labels = new() { ["ir1"] = "Starts", ["ir2"] = "Ends", ["ID"] = "Category" } },
                new TableComposable { Kind = "formats", Formats = new() { ["ID"] = new() { Mask = "000" } } },
            ] } },
        };
        using var query = await _client.PostAsJsonAsync("/api/reports/open/query", state, ct);
        using var data = JsonDocument.Parse(await query.Content.ReadAsStringAsync(ct));
        Assert.Single(data.RootElement.GetProperty("rows").EnumerateArray());
        using var csv = await _client.PostAsJsonAsync("/api/download/open/csv", state, ct);
        csv.EnsureSuccessStatusCode();
        var text = await csv.Content.ReadAsStringAsync(ct);
        Assert.Contains("Starts,Ends,Label,Category", text);
        Assert.Contains(",first,001", text);
        Assert.Contains(",second,002", text);
        Assert.Equal("false", csv.Headers.GetValues("X-IR-Truncated").Single());

        using var html = await _client.PostAsJsonAsync("/api/download/open/html", state, ct);
        html.EnsureSuccessStatusCode();
        var markup = await html.Content.ReadAsStringAsync(ct);
        Assert.Contains(">Starts</th>", markup);
        Assert.Contains(">002</td>", markup);
        Assert.Contains(">second</td>", markup);

        state.Range.From = "bad";
        using var lov = await _client.PostAsJsonAsync("/api/reports/open/lov", new { document = state, table = "events", column = "LABEL" }, ct);
        lov.EnsureSuccessStatusCode();
        using var choices = JsonDocument.Parse(await lov.Content.ReadAsStringAsync(ct));
        Assert.Equal(["first", "second"], choices.RootElement.GetProperty("items").EnumerateArray().Select(i => i.GetString()));

        using var capped = await _client.PostAsJsonAsync("/api/download/capped/csv", state, ct);
        capped.EnsureSuccessStatusCode();
        Assert.Equal("true", capped.Headers.GetValues("X-IR-Truncated").Single());
        Assert.DoesNotContain(",second,", await capped.Content.ReadAsStringAsync(ct));
        using var incomplete = await _client.PostAsJsonAsync("/api/download/capped/html", state, ct);
        Assert.Equal(HttpStatusCode.UnprocessableEntity, incomplete.StatusCode);

        state.Tables["points"] = new() { From = "definition", Composables = [
            new() { Kind = "chart", Type = "bar", Label = "LABEL", Values = [new() { Id = "ir91", Col = "ID" }] },
        ] };
        state.Tables["events"].From = "points";
        var child = state.Tables["events"].Composables!;
        child.Single(c => c.Kind.Trim() == "calendar").Category = "ir91";
        child.Single(c => c.Kind == "compute").Computed![0].Expr = "TO_DATE('2026-01-01') + ir91";
        using var derived = await _client.PostAsJsonAsync("/api/download/open/html", state, ct);
        derived.EnsureSuccessStatusCode();
        Assert.DoesNotContain("<caption>Chart data</caption>", await derived.Content.ReadAsStringAsync(ct));
    }

    [Theory]
    [InlineData("scatter", false)]
    [InlineData("scatter", true)]
    [InlineData("bubble", false)]
    [InlineData("bubble", true)]
    [InlineData("kpi", false)]
    public async Task Chart_downloads_keep_point_and_KPI_ids_labels_and_formats(string type, bool grouped)
    {
        var aggregate = grouped || type == "kpi";
        var chart = new TableComposable
        {
            Kind = "chart", Type = type, Label = grouped ? "LABEL" : null,
            Values = [new() { Id = "ir7", Col = "ID", Fn = aggregate ? AggregateFn.Sum : null },
                new() { Id = "ir2", Col = "ID", Fn = aggregate ? AggregateFn.Max : null }],
        };
        if (type == "bubble") chart.Values.Add(new() { Id = "ir9", Col = "ID", Fn = aggregate ? AggregateFn.Sum : null });
        var state = new ReportState { ActiveTable = "points", Tables = new() { ["points"] = new()
        {
            From = "definition", Composables = [chart, new() { Kind = "labels", Labels = new() { ["ir7"] = "East" } },
                new() { Kind = "formats", Formats = new() { ["ir7"] = new() { Mask = "000" } } }],
        } } };
        var ct = TestContext.Current.CancellationToken;
        var expected = type == "kpi" ? "003" : "002";
        using var csv = await _client.PostAsJsonAsync("/api/download/open/csv", state, ct);
        csv.EnsureSuccessStatusCode();
        var text = await csv.Content.ReadAsStringAsync(ct);
        Assert.Contains("East,", text);
        Assert.Contains(expected + ",2", text);
        using var html = await _client.PostAsJsonAsync("/api/download/open/html", state, ct);
        html.EnsureSuccessStatusCode();
        var markup = await html.Content.ReadAsStringAsync(ct);
        Assert.Contains(">East</th>", markup);
        Assert.Contains($">{expected}</td>", markup);
    }

    [Fact]
    public async Task Html_is_a_built_in_download_with_authorized_state_and_a_self_contained_document()
    {
        using var response = await _client.PostAsJsonAsync("/api/download/open/html", new {
            page = new { index = 2, size = 1 }, activeTable = "base",
            tables = new { @base = new { from = "definition", composables = new object[] {
                new { kind = "select", columns = new[] { "LABEL" } },
                new { kind = "labels", labels = new { LABEL = "<Label>" } },
                new { kind = "sort", sorts = new[] { new { col = "ID", dir = "desc" } } },
                new { kind = "filter", filters = new[] { new { expr = "ID > 0" } } },
            } } },
        }, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("text/html", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal("utf-8", response.Content.Headers.ContentType.CharSet);
        Assert.Equal("attachment", response.Content.Headers.ContentDisposition!.DispositionType);
        // The definition's title names the file.
        Assert.Equal("Orders-print.html", response.Content.Headers.ContentDisposition.FileName!.Trim('"'));
        Assert.True(response.Headers.CacheControl!.NoStore);
        var html = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.StartsWith("<!doctype html>", html);
        Assert.Contains("<title>Orders &lt;print&gt;</title>", html);
        Assert.Contains("<style>", html);
        Assert.Contains("&lt;Label&gt;", html);
        Assert.DoesNotContain("<script", html);
        Assert.DoesNotContain(">Id</th>", html);
        Assert.Contains("2 of 2 rows", html);
        Assert.True(html.IndexOf("second", StringComparison.Ordinal) < html.IndexOf("first", StringComparison.Ordinal));
        Assert.Contains("html", _app!.Services.GetRequiredService<IInteractiveReportDownloadWriter>().SupportedFormats);
    }

    [Theory]
    [InlineData("locked", HttpStatusCode.Forbidden, "IR-1100")]
    [InlineData("capped", HttpStatusCode.UnprocessableEntity, "IR-1102")]
    [InlineData("oversized", HttpStatusCode.UnprocessableEntity, "IR-1102")]
    public async Task Html_export_enforces_permissions_and_refuses_incomplete_documents(string name, HttpStatusCode status, string code)
    {
        using var response = await _client.PostAsJsonAsync($"/api/download/{name}/html", new { }, cancellationToken: TestContext.Current.CancellationToken);
        Assert.Equal(status, response.StatusCode);
        Assert.Equal(code, (await ReadJson(response)).GetProperty("code").GetString());
        Assert.Null(response.Content.Headers.ContentDisposition);
    }

    [Fact]
    public async Task Schema_carries_the_resolved_feature_set()
    {
        var open = await GetJson("/api/reports/open/schema");
        Assert.Equal(17, open.GetProperty("limits").GetProperty("maxChartSeries").GetInt32());
        Assert.Equal(
            ReportFeatures.All,
            open.GetProperty("features").EnumerateArray().Select(f => f.GetString()!).ToArray());

        var locked = await GetJson("/api/reports/locked/schema");
        Assert.Equal(12, locked.GetProperty("limits").GetProperty("maxChartSeries").GetInt32());
        Assert.Equal(
            ["search", "sort"],
            locked.GetProperty("features").EnumerateArray().Select(f => f.GetString()!).ToArray());
        Assert.False(locked.TryGetProperty("styleSheet", out _));
        Assert.False(open.TryGetProperty("styleSheet", out _));
    }

    [Fact]
    public async Task Export_is_refused_when_download_is_not_whitelisted()
    {
        using var refused = await _client.PostAsync("/api/download/locked/csv", JsonContent.Create(new { }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        var problem = await ReadJson(refused);
        Assert.Equal("IR-1100", problem.GetProperty("code").GetString());
        Assert.Contains("download", problem.GetProperty("details").GetString());

        using var allowed = await _client.PostAsync("/api/download/open/csv", JsonContent.Create(new
            {
                page = new { index = 2, size = 1 },
                activeTable = "base",
                tables = new
                {
                    @base = new
                    {
                        from = "definition",
                        composables = new object[]
                        {
                            new { kind = "labels", labels = new { LABEL = "Renamed" } },
                        },
                    },
                },
            }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);
        Assert.Equal("text/csv", allowed.Content.Headers.ContentType?.MediaType);
        Assert.Equal("false", allowed.Headers.GetValues("X-IR-Truncated").Single());
        var csv = await allowed.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.Contains("Id,Renamed\r\n", csv);
        Assert.Contains("1,first\r\n", csv);
        Assert.Contains("2,second\r\n", csv);
    }

    [Fact]
    public async Task Saved_report_creation_is_refused_when_savedReports_is_not_whitelisted()
    {
        var lockedId = await ReportDocumentTestIds.Default(_app!.Services, "locked");
        var openId = await ReportDocumentTestIds.Default(_app.Services, "open");
        var body = new { title = "Blocked", state = new { } };
        using var refused = await _client.PostAsync($"/api/reports/locked/saved", JsonContent.Create(body), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, refused.StatusCode);
        var problem = await ReadJson(refused);
        Assert.Equal("IR-1100", problem.GetProperty("code").GetString());
        Assert.Contains("savedReports", problem.GetProperty("details").GetString());

        using var allowed = await _client.PostAsync($"/api/reports/open/saved", JsonContent.Create(new { title = "Allowed", state = new { } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, allowed.StatusCode);
    }

    [Fact]
    public async Task Query_stays_feature_blind_for_presentation_tokens()
    {
        // Filters and breaks are not whitelisted on "locked", yet the document is
        // valid — the whitelist gates chrome and the two enforced endpoints, not state.
        var state = new
        {
            activeTable = "base",
            tables = new
            {
                @base = new
                {
                    @from = "definition",
                    composables = new object[]
                    {
                        new { kind = "filter", filters = new[] { new { expr = "ID = 1" } } },
                        new { kind = "break", breaks = new[] { "LABEL" } },
                    },
                },
            },
        };
        using var response = await _client.PostAsync("/api/reports/locked/query", JsonContent.Create(state), TestContext.Current.CancellationToken);
        var result = await ReadJson(response);
        Assert.Equal(1, result.GetProperty("rows").GetArrayLength());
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
}
