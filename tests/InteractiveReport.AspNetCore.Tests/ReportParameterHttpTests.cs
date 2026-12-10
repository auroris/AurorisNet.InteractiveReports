using System.Net;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text.Json;
using InteractiveReport.Core.SavedReports;
using InteractiveReport.Core.Model;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace InteractiveReport.AspNetCore.Tests;

public sealed class ReportParameterHttpTests : IAsyncLifetime
{
    private readonly string _root = Directory.CreateTempSubdirectory("ir-parameters-").FullName;
    private readonly TestClock _clock = new();
    private WebApplication _app = null!;
    private HttpClient _client = null!;
    private static CancellationToken Ct => TestContext.Current.CancellationToken;
    private const string SavedCutoff = "2025-03-01T08:00:00Z";
    private const string ConfiguredFile = "orders.json";
    private static readonly object Tables = new { data = new { from = "definition" } };

    private sealed class TestClock : TimeProvider
    {
        internal DateTimeOffset Now = DateTimeOffset.Parse("2026-12-01T05:55:00Z");
        public override DateTimeOffset GetUtcNow() => Now;
    }

    public async ValueTask InitializeAsync()
    {
        await File.WriteAllTextAsync(Path.Combine(_root, "appsettings.json"), """
            { "InteractiveReport": {
              "Reports": {
                "orders": {
                  "connection": "db", "dialect": "Sqlite", "authorization": { "allowAnonymous": true },
                  "sql": "SELECT ID,LABEL FROM ITEMS WHERE ID >= @min AND LABEL = @region",
                  "timeZone": "America/Regina", "documentFiles": ["orders.json"],
                  "parameters": {
                    "region": { "type": "text", "label": "Area", "default": "A",
                                "choices": [{ "value": "A", "label": "First" }, { "value": "B", "label": "Second" }] },
                    "period": { "type": "period", "label": "Period", "required": true, "default": "thisMonth" },
                    "min": { "type": "number", "label": "Minimum", "default": 1.5 },
                    "date": { "type": "date", "label": "Local day", "default": "today" }
                  },
                  "defaultState": { "parameters": { "min": 1.5, "region": "A" } }
                },
                "plain": { "connection":"db", "dialect":"Sqlite", "sql":"SELECT ID FROM ITEMS", "authorization":{"allowAnonymous":true} },
                "stages": { "connection":"db", "dialect":"Sqlite", "sql":"SELECT ID FROM ITEMS", "authorization":{"allowAnonymous":true}, "timeZone": "UTC",
                  "title": "Étapes / ended:\u0007 \\..\\Q4", "parameters": { "period": { "type": "period", "label": "Period", "default": "lastMonth" } } }
              },
              "savedReports": { "connection": "db" }, "administrators": ["admin"]
            } }
            """, Ct);
        await File.WriteAllTextAsync(Path.Combine(_root, ConfiguredFile), """
            { "title":"Configured", "default":true, "state":{"activeTable":"data","tables":{"data":{"from":"definition"}},
                "parameters":{"region":"B"}, "asOf":"2025-03-01T08:00:00Z"} }
            """, Ct);
        var db = $"Data Source={Path.Combine(_root, "data.db")};Pooling=False";
        await using (var connection = new SqliteConnection(db))
        {
            await connection.OpenAsync(Ct);
            await using var seed = connection.CreateCommand();
            seed.CommandText = "CREATE TABLE ITEMS(ID INTEGER PRIMARY KEY,LABEL TEXT); INSERT INTO ITEMS VALUES (1,'A'),(2,'A'),(3,'B');";
            await seed.ExecuteNonQueryAsync(Ct);
        }
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = _root });
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["InteractiveReport:Reports:orders:parameters:region:label"] = "Region",
        });
        builder.Services.AddSingleton<TimeProvider>(_clock);
        builder.Services.AddInteractiveReports(builder.Configuration).AddConnection("db", _ => new SqliteConnection(db));
        builder.Services.AddInteractiveReportFileDownload();
        _app = builder.Build();
        _app.Use(async (ctx, next) =>
        {
            ctx.User = new ClaimsPrincipal(new ClaimsIdentity([new Claim(ClaimTypes.NameIdentifier, "admin")], "test"));
            await next();
        });
        _app.MapInteractiveReportJson("/reports");
        _app.MapInteractiveReportFileDownload("/file");
        await _app.StartAsync(Ct);
        var address = _app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        _client = new HttpClient { BaseAddress = new Uri(address) };
    }

    public async ValueTask DisposeAsync()
    {
        _client?.Dispose();
        if (_app is not null) await _app.DisposeAsync();
        Directory.Delete(_root, true);
    }

    [Fact]
    public async Task Schema_uses_source_order_and_typed_defaults_with_fresh_local_dates_on_a_cache_hit()
    {
        var first = await _client.GetFromJsonAsync<JsonElement>("/reports/orders/schema", Ct);
        var parameters = first.GetProperty("parameters").EnumerateArray().ToArray();
        Assert.Equal(["region", "period", "min", "date"], parameters.Select(p => p.GetProperty("name").GetString()));
        Assert.Equal("Region", parameters[0].GetProperty("label").GetString());
        Assert.Equal(2, parameters[0].GetProperty("choices").GetArrayLength());
        Assert.True(parameters[1].GetProperty("required").GetBoolean());
        Assert.Equal("period", parameters[1].GetProperty("type").GetString());
        Assert.Equal("2026-11-01", parameters[1].GetProperty("default").GetProperty("from").GetString());
        Assert.Equal(1.5m, parameters[2].GetProperty("default").GetDecimal());
        Assert.Equal(1.5m, first.GetProperty("defaultState").GetProperty("parameters").GetProperty("min").GetDecimal());
        Assert.Equal("2026-11-30", parameters[3].GetProperty("default").GetString());
        Assert.Equal("America/Regina", first.GetProperty("timeZone").GetString());
        Assert.Equal("2026-11-30", first.GetProperty("today").GetString());
        _clock.Now = _clock.Now.AddMinutes(10);
        var next = await _client.GetFromJsonAsync<JsonElement>("/reports/orders/schema", Ct);
        Assert.Equal("2026-12-01", next.GetProperty("today").GetString());
        Assert.Equal("2026-12-01", next.GetProperty("parameters")[1].GetProperty("default").GetProperty("from").GetString());
        Assert.Equal(first.GetProperty("columns").GetRawText(), next.GetProperty("columns").GetRawText());
        var plain = await _client.GetFromJsonAsync<JsonElement>("/reports/plain/schema", Ct);
        Assert.Equal(0, plain.GetProperty("parameters").GetArrayLength());
        Assert.False(string.IsNullOrEmpty(plain.GetProperty("timeZone").GetString()));
        Assert.True(DateOnly.TryParse(plain.GetProperty("today").GetString(), out _));
    }

    [Fact]
    public async Task Query_LOV_and_download_use_the_same_values_and_check_parameter_paths()
    {
        var state = new { activeTable = "data", tables = Tables, parameters = new { region = " B " }, asOf = SavedCutoff };
        using var query = await _client.PostAsJsonAsync("/reports/orders/query", state, Ct);
        var data = await Body(query);
        Assert.Single(data.GetProperty("rows").EnumerateArray());
        var document = data.GetProperty("document");
        Assert.Equal("B", document.GetProperty("parameters").GetProperty("region").GetString());
        Assert.Equal(DateTimeOffset.Parse(SavedCutoff), document.GetProperty("asOf").GetDateTimeOffset());
        using var lov = await _client.PostAsJsonAsync("/reports/orders/lov", new { document = state, table = "data", column = "LABEL" }, Ct);
        Assert.Equal("B", Assert.Single((await Body(lov)).GetProperty("items").EnumerateArray()).GetString());
        using var csv = await _client.PostAsJsonAsync("/file/orders/csv", state, Ct);
        csv.EnsureSuccessStatusCode();
        Assert.Contains("3,B", await csv.Content.ReadAsStringAsync(Ct));
        // A report without a title names its file after the report, followed by the period it resolved.
        Assert.Equal("orders-2026-11-01-2026-11-30.csv", csv.Content.Headers.ContentDisposition!.FileNameStar);
        var invalid = new { activeTable = "data", tables = Tables, parameters = new { region = "X" } };
        foreach (var path in new[] { "/reports/orders/query", "/file/orders/csv", "/reports/orders/saved", "/reports/admin/orders/documents", "/reports/orders/lov" })
        {
            object posted = path.EndsWith("/lov", StringComparison.Ordinal) ? new { document = invalid, table = "data", column = "LABEL" } :
                path.EndsWith("/saved", StringComparison.Ordinal) || path.EndsWith("/documents", StringComparison.Ordinal) ? new { title = "Invalid", state = invalid } : invalid;
            using var response = await _client.PostAsJsonAsync(path, posted, Ct);
            await Invalid(response, "parameters.region");
        }
    }

    [Fact]
    public async Task A_download_is_named_after_the_title_and_the_period_without_path_or_control_characters()
    {
        var state = new { activeTable = "data", tables = Tables, parameters = new { period = new { from = "2026-10-01", to = "2026-10-31" } } };
        foreach (var format in new[] { "csv", "html" })
        {
            using var file = await _client.PostAsJsonAsync("/file/stages/" + format, state, Ct);
            file.EnsureSuccessStatusCode();
            var disposition = file.Content.Headers.ContentDisposition!;
            Assert.Equal("attachment", disposition.DispositionType);
            Assert.Equal("Étapes-ended-..-Q4-2026-10-01-2026-10-31." + format, disposition.FileNameStar);
            // The plain name, for clients that do not read the UTF-8 one, has no character outside ASCII.
            Assert.Equal("_tapes-ended-..-Q4-2026-10-01-2026-10-31." + format, disposition.FileName!.Trim('"'));
            // A page keeps the title as written, escaped as markup.
            if (format == "html") Assert.Contains("..\\Q4</title>", await file.Content.ReadAsStringAsync(Ct));
        }
        // Without a value, the period's default resolves and names the file: last month on 1 December in UTC.
        using var unset = await _client.PostAsJsonAsync("/file/stages/csv", new { activeTable = "data", tables = Tables }, Ct);
        unset.EnsureSuccessStatusCode();
        Assert.Equal("Étapes-ended-..-Q4-2026-11-01-2026-11-30.csv", unset.Content.Headers.ContentDisposition!.FileNameStar);
    }

    [Fact]
    public async Task Saving_updating_importing_and_reopening_preserve_values_and_refresh_the_cutoff()
    {
        var state = new { activeTable = "data", tables = Tables, parameters = new { region = "A" }, asOf = SavedCutoff };
        using var create = await _client.PostAsJsonAsync("/reports/orders/saved", new { title = "Mine", state }, Ct);
        var id = (await Body(create)).GetProperty("id").GetInt64();
        var store = _app.Services.GetRequiredService<ISavedReportStore>();
        async Task Check(long key, string expected)
        {
            var record = await store.Get(key, Ct);
            var stored = JsonSerializer.Deserialize<JsonElement>(record!.StateJson!);
            Assert.False(stored.TryGetProperty("asOf", out _));
            Assert.Equal(expected, stored.GetProperty("parameters").GetProperty("region").GetString());
            Assert.Equal("2026-11-30", stored.GetProperty("parameters").GetProperty("date").GetString());
        }
        await Check(id, "A");
        var updated = new { state.activeTable, state.tables, parameters = new { region = "B" }, state.asOf };
        using var update = await _client.PutAsJsonAsync($"/reports/{id}", new { state = updated }, Ct);
        update.EnsureSuccessStatusCode();
        await Check(id, "B");
        using var invalid = await _client.PutAsJsonAsync($"/reports/{id}", new { state = new { parameters = new { region = "unknown" } } }, Ct);
        await Invalid(invalid, "parameters.region");
        using var badCutoff = await _client.PutAsJsonAsync($"/reports/{id}", new { state = new { asOf = new { } } }, Ct);
        await Invalid(badCutoff, "asOf");
        using var import = await _client.PostAsJsonAsync("/reports/admin/orders/documents", new { title = "Imported", state = updated }, Ct);
        await Check((await Body(import)).GetProperty("id").GetInt64(), "B");
        // A metadata edit also cleans up the cutoff on an existing stored document.
        var previous = (await store.Get(id, Ct))!;
        var stale = JsonSerializer.Deserialize<ReportState>(previous.StateJson!, IrJson.Options)!;
        stale.AsOf = SavedCutoff;
        Assert.True(await store.Update(previous with { StateJson = JsonSerializer.Serialize(stale, IrJson.Options) }, previous, Ct));
        using var rename = await _client.PutAsJsonAsync($"/reports/{id}", new { title = "Renamed" }, Ct);
        rename.EnsureSuccessStatusCode();
        await Check(id, "B");
        _clock.Now = _clock.Now.AddMinutes(10);
        var document = (await _client.GetFromJsonAsync<JsonElement>($"/reports/orders/{id}", Ct)).GetProperty("result").GetProperty("document");
        Assert.Equal("2026-11-30", document.GetProperty("parameters").GetProperty("date").GetString());
        Assert.Equal(_clock.Now, document.GetProperty("asOf").GetDateTimeOffset());
        await _app.Services.GetRequiredService<ConfiguredReportDocumentSynchronizer>().EnsureSynced(Ct);
        var configured = (await _client.GetFromJsonAsync<JsonElement>("/reports/orders/default", Ct)).GetProperty("result").GetProperty("document");
        Assert.Equal("B", configured.GetProperty("parameters").GetProperty("region").GetString());
        Assert.Equal("2026-12-01", configured.GetProperty("parameters").GetProperty("date").GetString());
        Assert.Equal(_clock.Now, configured.GetProperty("asOf").GetDateTimeOffset());
        var configuredId = (await store.FindDefault("orders", Ct))!.Id;
        var file = await _client.GetFromJsonAsync<JsonElement>($"/reports/admin/saved/{configuredId}/document", Ct);
        Assert.False(file.GetProperty("state").TryGetProperty("asOf", out _));
    }

    [Theory]
    [InlineData("parameters", "[]")]
    [InlineData("parameters", "5")]
    [InlineData("asOf", "{}")]
    [InlineData("asOf", "[]")]
    public async Task Typed_JSON_shape_errors_use_the_document_path(string field, string json)
    {
        var state = JsonSerializer.Deserialize<JsonElement>("{\"" + field + "\":" + json + "}");
        foreach (var path in new[] { "/reports/orders/query", "/file/orders/csv", "/reports/orders/lov", "/reports/orders/saved", "/reports/admin/orders/documents" })
        {
            object body = path.EndsWith("/lov", StringComparison.Ordinal) ? new { document = state } :
                path.EndsWith("/saved", StringComparison.Ordinal) || path.EndsWith("/documents", StringComparison.Ordinal) ? new { state, title = "Bad" } : state;
            using var response = await _client.PostAsJsonAsync(path, body, Ct);
            await Invalid(response, field);
        }
    }

    [Theory]
    [InlineData("""{"parameters":{"unknown":7}}""", "parameters.unknown")]
    [InlineData("""{"parameters":{"min":"2"}}""", "parameters.min")]
    [InlineData("""{"asOf":"yesterday"}""", "asOf")]
    [InlineData("""{"asOf":{}}""", "asOf")]
    public async Task Configured_files_validate_edited_source_before_dropping_request_fields(string state, string path)
    {
        var files = _app.Services.GetRequiredService<ConfiguredReportDocumentStore>();
        await File.WriteAllTextAsync(Path.Combine(_root, ConfiguredFile), """{"title":"Editing","state":""" + state + "}", Ct);
        var invalid = Assert.Throws<ReportValidationException>(() => files.Find("orders", ConfiguredFile));
        Assert.Equal(path, Assert.Single(invalid.Errors).Path);
        var startup = Assert.Throws<InvalidOperationException>(() => files.ValidateDefaults("orders", [ConfiguredFile]));
        Assert.Contains($"Report 'orders': document file '{ConfiguredFile}'", startup.Message);
        Assert.Contains(path, startup.Message);
    }

    [Fact]
    public async Task General_malformed_JSON_still_uses_the_existing_parser_error()
    {
        using var posted = new StringContent("""{"asOf":#}""", System.Text.Encoding.UTF8, "application/json");
        using var response = await _client.PostAsync("/reports/orders/query", posted, Ct);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal(InteractiveReportErrorCodes.MalformedReportState, problem.GetProperty("code").GetString());
    }

    private static async Task<JsonElement> Body(HttpResponseMessage response)
    {
        var body = await response.Content.ReadAsStringAsync(Ct);
        Assert.True(response.IsSuccessStatusCode, body);
        return JsonSerializer.Deserialize<JsonElement>(body);
    }

    private static async Task Invalid(HttpResponseMessage response, string field)
    {
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>(Ct);
        Assert.Equal("IR-1201", problem.GetProperty("code").GetString());
        Assert.True(problem.GetProperty("validation").TryGetProperty(field, out _), problem.GetRawText());
    }
}
