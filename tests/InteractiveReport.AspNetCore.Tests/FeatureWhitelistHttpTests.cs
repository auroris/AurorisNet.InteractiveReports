using System.Collections;
using System.Data;
using System.Data.Common;
using System.Diagnostics.CodeAnalysis;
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
    private CapturingSqlServerState _sqlServerCapture = null!;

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
            ["InteractiveReport:Reports:sqlserverOpen:Connection"] = "SqlServerFake",
            ["InteractiveReport:Reports:sqlserverOpen:Dialect"] = "SqlServer",
            ["InteractiveReport:Reports:sqlserverOpen:Sql"] = "SELECT LABEL FROM IR_FEATURE_TEST",
            ["InteractiveReport:Reports:sqlserverOpen:Authorization:AllowAnonymous"] = "true",
            ["InteractiveReport:SavedReports:Connection"] = "FeatureData",
        });

        _sqlServerCapture = new CapturingSqlServerState();
        builder.Services
            .AddInteractiveReports(builder.Configuration)
            .AddConnection("FeatureData", _ => new SqliteConnection(connectionString))
            .AddConnection("SqlServerFake", _ => new CapturingSqlServerConnection(_sqlServerCapture), ReportDialect.SqlServer);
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
    [InlineData("", null, "en")]
    [InlineData("", "fr-CA,fr;q=0.9,en;q=0.8", "fr-CA")]
    [InlineData("", "fr;q=0.2, en;q=0.9", "en")]
    // The page's own language comes before the browser's preferences.
    [InlineData("?appCulture=fr-CA", "en-US", "fr-CA")]
    [InlineData("?APPCULTURE=fr", "en-US", "fr-CA")]
    [InlineData("?appCulture=en-US", "fr-CA", "en")]
    [InlineData("?appCulture=de", "fr-CA", "en")]
    [InlineData("?appCulture=", "fr-CA", "fr-CA")]
    public async Task A_file_is_written_in_the_language_of_the_page(string query, string? accept, string expected)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/download/open/html" + query) { Content = JsonContent.Create(new { }) };
        if (accept is not null) request.Headers.TryAddWithoutValidation("Accept-Language", accept);
        using var response = await _client.SendAsync(request, TestContext.Current.CancellationToken);
        response.EnsureSuccessStatusCode();
        var html = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.StartsWith($"<!doctype html><html lang=\"{expected}\">", html);
        Assert.Contains(expected == "en" ? "2 of 2 rows" : "2 lignes sur 2", html);
    }

    [Fact]
    public async Task Excel_is_a_built_in_download_with_the_rules_of_the_others()
    {
        var token = TestContext.Current.CancellationToken;
        using var response = await _client.PostAsJsonAsync("/api/download/open/XLSX?appCulture=fr-CA", new {
            page = new { index = 2, size = 1 }, activeTable = "base",
            tables = new { @base = new { from = "definition", composables = new object[] {
                new { kind = "labels", labels = new { LABEL = "Nom" } },
                new { kind = "sort", sorts = new[] { new { col = "ID", dir = "desc" } } },
            } } },
        }, token);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", response.Content.Headers.ContentType!.MediaType);
        Assert.Equal("Orders-print.xlsx", response.Content.Headers.ContentDisposition!.FileName!.Trim('"'));
        Assert.Equal("false", response.Headers.GetValues("X-IR-Truncated").Single());
        // The stream of a real server refuses the synchronous writes that an archive makes.
        using var archive = new System.IO.Compression.ZipArchive(await response.Content.ReadAsStreamAsync(token));
        using var sheet = new StreamReader(archive.GetEntry("xl/worksheets/sheet1.xml")!.Open());
        var xml = await sheet.ReadToEndAsync(token);
        Assert.Contains(">Nom</t>", xml);
        Assert.Contains("<c r=\"A2\" s=\"3\"><v>2</v></c>", xml);
        Assert.Contains("<c r=\"A3\" s=\"3\"><v>1</v></c>", xml);

        using var capped = await _client.PostAsJsonAsync("/api/download/capped/xlsx", new { }, token);
        Assert.Equal("true", capped.Headers.GetValues("X-IR-Truncated").Single());
        using var locked = await _client.PostAsJsonAsync("/api/download/locked/xlsx", new { }, token);
        Assert.Equal(HttpStatusCode.Forbidden, locked.StatusCode);
    }

    [Fact]
    public void A_host_writer_that_knows_no_language_is_still_called()
    {
        IInteractiveReportDownloadWriter writer = new PlainWriter();
        Assert.Equal("orders.txt", writer.Write("orders", "txt", null!, "Title", System.Globalization.CultureInfo.GetCultureInfo("fr-CA")).FileName);
    }

    private sealed class PlainWriter : IInteractiveReportDownloadWriter
    {
        public IReadOnlyCollection<string> SupportedFormats => ["txt"];
        public InteractiveReportDownloadFile Write(string reportName, string format, ReportResult result)
            => new((_, _) => Task.CompletedTask, $"{reportName}.{format}", "text/plain");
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
    public async Task Download_refuses_an_unknown_format_and_matches_a_known_one_without_case()
    {
        var ct = TestContext.Current.CancellationToken;

        using var unknown = await _client.PostAsJsonAsync("/api/download/open/pdf", new { }, ct);
        Assert.Equal(HttpStatusCode.BadRequest, unknown.StatusCode);
        var problem = await ReadJson(unknown);
        Assert.Equal("IR-1101", problem.GetProperty("code").GetString());
        Assert.Equal(
            "format 'pdf' is not supported; supported formats: csv, xlsx, html",
            problem.GetProperty("details").GetString());
        Assert.Null(unknown.Content.Headers.ContentDisposition);

        // The format is refused before the report is looked up, so the answer is the same for a
        // report that does not exist or that the caller may not export.
        foreach (var name in new[] { "no-such-report", "locked" })
        {
            using var refused = await _client.PostAsJsonAsync($"/api/download/{name}/pdf", new { }, ct);
            Assert.Equal(HttpStatusCode.BadRequest, refused.StatusCode);
            Assert.Equal("IR-1101", (await ReadJson(refused)).GetProperty("code").GetString());
        }

        using var upper = await _client.PostAsJsonAsync("/api/download/open/CSV", new { }, ct);
        Assert.Equal(HttpStatusCode.OK, upper.StatusCode);
        Assert.Equal("text/csv", upper.Content.Headers.ContentType?.MediaType);
        Assert.Equal("Orders-print.csv", upper.Content.Headers.ContentDisposition!.FileNameStar);
        Assert.Contains("Id,Label\r\n", await upper.Content.ReadAsStringAsync(ct));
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

    [Fact]
    public async Task Csv_download_neutralizes_format_mask_and_newline_formula_payloads_while_keeping_formatted_negatives()
    {
        var ct = TestContext.Current.CancellationToken;
        var state = new ReportState
        {
            ActiveTable = "export",
            Tables = new()
            {
                ["export"] = new()
                {
                    From = "definition",
                    Composables =
                    [
                        new TableComposable
                        {
                            Kind = "filter",
                            Filters = [new FilterRule { Expr = "ID = 1" }],
                        },
                        new TableComposable
                        {
                            Kind = "compute",
                            Computed =
                            [
                                new() { Id = "ir1", Expr = "0" },
                                new() { Id = "ir2", Expr = "0" },
                                new() { Id = "ir3", Expr = "0" },
                                new() { Id = "ir4", Expr = "'\n=1+1'" },
                                new() { Id = "ir5", Expr = "-1234.5" },
                                new() { Id = "ir6", Expr = "-0.125" },
                                new() { Id = "ir7", Expr = "-42" },
                            ],
                        },
                        new TableComposable
                        {
                            Kind = "select",
                            Columns = ["ir1", "ir2", "ir3", "ir4", "ir5", "ir6", "ir7"],
                        },
                        new TableComposable
                        {
                            Kind = "labels",
                            Labels = new()
                            {
                                ["ir1"] = "MaskAdd",
                                ["ir2"] = "MaskSum",
                                ["ir3"] = "MaskLf",
                                ["ir4"] = "RawLf",
                                ["ir5"] = "Currency",
                                ["ir6"] = "Percent",
                                ["ir7"] = "Spaced",
                            },
                        },
                        new TableComposable
                        {
                            Kind = "formats",
                            Formats = new()
                            {
                                ["ir1"] = new() { Mask = "-0\"+1+1\"" },
                                ["ir2"] = new() { Mask = "-(0)+\"SUM(A1:A2)\"" },
                                ["ir3"] = new() { Mask = "\"\n=1+1\"0" },
                                ["ir5"] = new() { Mask = "$#,##0.00" },
                                ["ir6"] = new() { Mask = "0.0%" },
                                ["ir7"] = new() { Mask = " 0.00" },
                            },
                        },
                    ],
                },
            },
        };

        using var response = await _client.PostAsJsonAsync("/api/download/open/csv", state, ct);
        response.EnsureSuccessStatusCode();
        var bytes = await response.Content.ReadAsByteArrayAsync(ct);
        var csv = Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);

        Assert.Equal(
            "MaskAdd,MaskSum,MaskLf,RawLf,Currency,Percent,Spaced\r\n"
            + "'-0+1+1,'-(0)+SUM(A1:A2),\"'\n=1+10\",\"'\n=1+1\",\"-$1,234.50\",-12.5%,- 42.00\r\n",
            csv);
    }

    [Fact]
    public async Task Deeply_nested_48_level_two_arg_substr_query_on_sqlserver_stays_linear_with_ordered_bindings()
    {
        var ct = TestContext.Current.CancellationToken;

        // Run schema discovery first, so the captured commands below are the 48-level request's alone.
        using (var warmup = await _client.PostAsJsonAsync("/api/reports/sqlserverOpen/query", new { }, ct))
        {
            warmup.EnsureSuccessStatusCode();
        }
        _sqlServerCapture.Commands.Clear();

        const int depth = 48;
        var expr = "LABEL || '   '";
        for (var level = 1; level <= depth; level++)
        {
            expr = $"SUBSTR({expr}, {level})";
        }

        var state = new ReportState
        {
            ActiveTable = "nested",
            Tables = new()
            {
                ["nested"] = new()
                {
                    From = "definition",
                    Composables =
                    [
                        new TableComposable
                        {
                            Kind = "compute",
                            Computed = [new() { Id = "ir1", Expr = expr }],
                        },
                        new TableComposable { Kind = "select", Columns = ["ir1"] },
                    ],
                },
            },
        };

        using var response = await _client.PostAsJsonAsync("/api/reports/sqlserverOpen/query", state, ct);
        response.EnsureSuccessStatusCode();

        var mainCommand = _sqlServerCapture.Commands.First(cmd => !cmd.Sql.StartsWith("SELECT COUNT(*)", StringComparison.OrdinalIgnoreCase));
        Assert.True(mainCommand.Sql.Length < 10_000, $"Expected linear SQL length (<10,000 chars), got {mainCommand.Sql.Length}.");
        Assert.Contains("LEN(ir_sub.s + N'.') - 1", mainCommand.Sql, StringComparison.Ordinal);
        Assert.Equal("   ", mainCommand.Parameters["p0"]);
        for (var level = 1; level <= depth; level++)
        {
            Assert.Equal((decimal)level, mainCommand.Parameters[$"p{level}"]);
        }
    }

    private sealed class CapturingSqlServerState
    {
        public List<(string Sql, Dictionary<string, object?> Parameters)> Commands { get; } = [];
    }

    private sealed class CapturingSqlServerConnection(CapturingSqlServerState state) : DbConnection
    {
        private ConnectionState _connectionState = ConnectionState.Closed;

        [AllowNull]
        public override string ConnectionString { get; set; } = "";
        public override string Database => "FakeSqlServer";
        public override string DataSource => "FakeSqlServer";
        public override string ServerVersion => "16.00.1000";
        public override ConnectionState State => _connectionState;
        public override void ChangeDatabase(string databaseName) { }
        public override void Close() => _connectionState = ConnectionState.Closed;
        public override void Open() => _connectionState = ConnectionState.Open;
        protected override DbTransaction BeginDbTransaction(IsolationLevel isolationLevel) => throw new NotSupportedException();
        protected override DbCommand CreateDbCommand() => new CapturingSqlServerCommand(this, state);
    }

    private sealed class CapturingSqlServerCommand(DbConnection connection, CapturingSqlServerState state) : DbCommand
    {
        private readonly FakeParameterCollection _parameters = new();

        [AllowNull]
        public override string CommandText { get; set; } = "";
        public override int CommandTimeout { get; set; } = 30;
        public override CommandType CommandType { get; set; } = CommandType.Text;
        public override bool DesignTimeVisible { get; set; }
        public override UpdateRowSource UpdatedRowSource { get; set; }
        protected override DbConnection? DbConnection { get; set; } = connection;
        protected override DbParameterCollection DbParameterCollection => _parameters;
        protected override DbTransaction? DbTransaction { get; set; }
        public override void Cancel() { }
        public override int ExecuteNonQuery() => 0;
        public override object? ExecuteScalar() => 1L;
        public override void Prepare() { }
        protected override DbParameter CreateDbParameter() => new FakeParameter();

        protected override DbDataReader ExecuteDbDataReader(CommandBehavior behavior)
        {
            if ((behavior & CommandBehavior.SchemaOnly) == 0)
            {
                state.Commands.Add((
                    CommandText,
                    _parameters.Items.ToDictionary(p => p.ParameterName, p => p.Value, StringComparer.OrdinalIgnoreCase)));
            }

            var table = new DataTable();
            if (CommandText.StartsWith("SELECT COUNT(*)", StringComparison.OrdinalIgnoreCase))
            {
                table.Columns.Add("count", typeof(long));
                table.Rows.Add(1L);
            }
            else if (CommandText.Contains("[__irc1]", StringComparison.OrdinalIgnoreCase))
            {
                table.Columns.Add("__irc1", typeof(string));
                table.Rows.Add("first   ");
            }
            else
            {
                table.Columns.Add("LABEL", typeof(string));
                if ((behavior & CommandBehavior.SchemaOnly) == 0)
                {
                    table.Rows.Add("first   ");
                }
            }
            return table.CreateDataReader();
        }
    }

    private sealed class FakeParameter : DbParameter
    {
        public override DbType DbType { get; set; }
        public override ParameterDirection Direction { get; set; } = ParameterDirection.Input;
        public override bool IsNullable { get; set; }
        [AllowNull]
        public override string ParameterName { get; set; } = "";
        public override int Size { get; set; }
        [AllowNull]
        public override string SourceColumn { get; set; } = "";
        public override bool SourceColumnNullMapping { get; set; }
        public override object? Value { get; set; }
        public override void ResetDbType() { }
    }

    private sealed class FakeParameterCollection : DbParameterCollection
    {
        public List<FakeParameter> Items { get; } = [];
        public override int Count => Items.Count;
        public override object SyncRoot => ((ICollection)Items).SyncRoot;
        public override int Add(object value) { Items.Add((FakeParameter)value); return Items.Count - 1; }
        public override void AddRange(Array values) { foreach (FakeParameter item in values) Items.Add(item); }
        public override void Clear() => Items.Clear();
        public override bool Contains(object value) => Items.Contains((FakeParameter)value);
        public override bool Contains(string value) => IndexOf(value) >= 0;
        public override void CopyTo(Array array, int index) => ((ICollection)Items).CopyTo(array, index);
        public override IEnumerator GetEnumerator() => Items.GetEnumerator();
        public override int IndexOf(object value) => Items.IndexOf((FakeParameter)value);
        public override int IndexOf(string parameterName) => Items.FindIndex(p => string.Equals(p.ParameterName, parameterName, StringComparison.OrdinalIgnoreCase));
        public override void Insert(int index, object value) => Items.Insert(index, (FakeParameter)value);
        public override void Remove(object value) => Items.Remove((FakeParameter)value);
        public override void RemoveAt(int index) => Items.RemoveAt(index);
        public override void RemoveAt(string parameterName) => Items.RemoveAt(IndexOf(parameterName));
        protected override DbParameter GetParameter(int index) => Items[index];
        protected override DbParameter GetParameter(string parameterName) => Items[IndexOf(parameterName)];
        protected override void SetParameter(int index, DbParameter value) => Items[index] = (FakeParameter)value;
        protected override void SetParameter(string parameterName, DbParameter value) => Items[IndexOf(parameterName)] = (FakeParameter)value;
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
