using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Security.Claims;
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
/// The packaged pages: anonymous shells that render identically for any report name
/// (no existence disclosure — the element's schema call is the gate), reference the
/// packaged script by absolute prefix so api-base inference works, encode every
/// injected value, and disappear behind ViewerPagesEnabled.
/// </summary>
public sealed class ViewerPageHttpTests : IAsyncLifetime
{
    private string _tempRoot = "";
    private WebApplication? _app;
    private HttpClient _client = null!;
    private long _securedId;

    public async ValueTask InitializeAsync()
    {
        _tempRoot = Directory.CreateTempSubdirectory("interactive-report-pages-").FullName;
        var dataPath = Path.Combine(_tempRoot, "pages-data.db");
        var connectionString = $"Data Source={dataPath};Pooling=False";

        await using (var connection = new SqliteConnection(connectionString))
        {
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = "CREATE TABLE IR_PAGE_TEST (ID INTEGER PRIMARY KEY); INSERT INTO IR_PAGE_TEST (ID) VALUES (1);";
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
            // Deliberately NOT allowAnonymous: proves the shell is public while the
            // data endpoints stay gated.
            ["InteractiveReport:Reports:secured:DataSource"] = connectionString,
            ["InteractiveReport:Reports:secured:Provider"] = "sqlite",
            ["InteractiveReport:Reports:secured:Sql"] = "SELECT ID FROM IR_PAGE_TEST",
            ["InteractiveReport:SavedReports:DataSource"] = connectionString,
            ["InteractiveReport:SavedReports:Provider"] = "sqlite",
        });
        builder.Services.AddInteractiveReports(builder.Configuration);

        _app = builder.Build();
        _app.MapInteractiveReportJson("/api/reports");
        await _app.StartAsync();

        var address = _app.Services.GetRequiredService<IServer>()
            .Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        _client = new HttpClient { BaseAddress = new Uri(address) };
        _securedId = await ReportDocumentTestIds.Default(_app.Services, "secured");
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

    [Fact]
    public async Task The_viewer_shell_is_anonymous_while_the_data_endpoints_stay_gated()
    {
        using var page = await _client.GetAsync("/api/reports/secured/view", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Equal("text/html", page.Content.Headers.ContentType?.MediaType);
        Assert.Equal("no-store", page.Headers.CacheControl?.ToString());
        var html = await page.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.Contains("src=\"/api/reports/ui/ir.js\"", html);
        Assert.Contains("<interactive-report report=\"secured\">", html);
        Assert.DoesNotContain("api-base", html);

        using var schema = await _client.GetAsync("/api/reports/secured/schema", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Unauthorized, schema.StatusCode);
    }

    [Fact]
    public async Task The_shell_renders_identically_for_unknown_names_and_encodes_injected_values()
    {
        using var unknown = await _client.GetAsync("/api/reports/unknown/view", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, unknown.StatusCode);
        Assert.Contains("report=\"unknown\"", await unknown.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));

        // "><script>alert(1)</script> as the saved-report value, then "><script>alert(1) as the report name.
        using var hostile = await _client.GetAsync(
            "/api/reports/unknown/view?saved-report=%22%3E%3Cscript%3Ealert(1)%3C/script%3E", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, hostile.StatusCode);
        var html = await hostile.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.DoesNotContain("<script>", html);
        Assert.DoesNotContain("\"><script", html);
        Assert.Contains("<interactive-report report=\"unknown\" saved-report=\"&quot;&gt;&lt;script&gt;", html);

        using var hostileName = await _client.GetAsync(
            "/api/reports/%22%3E%3Cscript%3Ealert(1)/view", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, hostileName.StatusCode);
        var named = await hostileName.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.DoesNotContain("<script>", named);
        Assert.DoesNotContain("\"><script", named);
        Assert.Contains("<title>&quot;&gt;&lt;script&gt;", named);
        Assert.Contains("<interactive-report report=\"&quot;&gt;&lt;script&gt;", named);
        // The script address is the mapped prefix, whatever the name holds.
        Assert.Contains("<script type=\"module\" src=\"/api/reports/ui/ir.js\"></script>", named);
    }

    [Fact]
    public async Task The_packaged_script_is_served_with_validators_and_only_embedded_names_exist()
    {
        var ct = TestContext.Current.CancellationToken;

        using var script = await _client.GetAsync("/api/reports/ui/ir.js", ct);
        Assert.Equal(HttpStatusCode.OK, script.StatusCode);
        Assert.Equal("text/javascript", script.Content.Headers.ContentType?.MediaType);
        Assert.Equal("no-cache", script.Headers.CacheControl?.ToString());
        var tag = script.Headers.ETag;
        Assert.NotNull(tag);
        Assert.False(tag.IsWeak);
        Assert.NotEmpty(await script.Content.ReadAsByteArrayAsync(ct));

        // A browser that already holds this build gets no body back.
        using var revalidate = new HttpRequestMessage(HttpMethod.Get, "/api/reports/ui/ir.js");
        revalidate.Headers.IfNoneMatch.Add(tag);
        using var unchanged = await _client.SendAsync(revalidate, ct);
        Assert.Equal(HttpStatusCode.NotModified, unchanged.StatusCode);
        Assert.Equal(tag, unchanged.Headers.ETag);
        Assert.Empty(await unchanged.Content.ReadAsByteArrayAsync(ct));

        using var stale = new HttpRequestMessage(HttpMethod.Get, "/api/reports/ui/ir.js");
        stale.Headers.IfNoneMatch.Add(new EntityTagHeaderValue("\"0000000000000000\""));
        using var changed = await _client.SendAsync(stale, ct);
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);

        // The name is a key into the embedded resources and never a path.
        foreach (var missing in new[] { "nope.js", "..%2Fappsettings.json", "ir.js.bak", "ir.js.br", "ir.js.gz" })
        {
            using var response = await _client.GetAsync("/api/reports/ui/" + missing, ct);
            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
        }
    }

    [Theory]
    [InlineData("ir.js")]
    [InlineData("ir-admin.js")]
    [InlineData("ir-chart.js")]
    [InlineData("help.en.html")]
    public async Task A_packaged_asset_is_served_in_the_form_that_the_browser_accepts(string file)
    {
        var ct = TestContext.Current.CancellationToken;
        async Task<HttpResponseMessage> Get(string? accept, EntityTagHeaderValue? held = null)
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, "/api/reports/ui/" + file);
            if (accept is not null) request.Headers.TryAddWithoutValidation("Accept-Encoding", accept);
            if (held is not null) request.Headers.IfNoneMatch.Add(held);
            return await _client.SendAsync(request, ct);
        }

        using var plain = await Get(null);
        // `npm run build` makes the copies. Without that step there is only the plain form to serve.
        var built = typeof(UiEndpoints).Assembly.GetManifestResourceNames();
        Assert.SkipUnless(built.Contains($"InteractiveReport.Client.Json.Ui.{file}.br"), "Ui/dist holds no compressed copies");
        var content = await plain.Content.ReadAsByteArrayAsync(ct);
        Assert.Empty(plain.Content.Headers.ContentEncoding);
        Assert.Equal(["Accept-Encoding"], plain.Headers.Vary);

        using var brotli = await Get("gzip, deflate, br, zstd");
        Assert.Equal(["br"], brotli.Content.Headers.ContentEncoding);
        Assert.Equal(["Accept-Encoding"], brotli.Headers.Vary);
        Assert.Equal(plain.Content.Headers.ContentType, brotli.Content.Headers.ContentType);
        var packed = await brotli.Content.ReadAsByteArrayAsync(ct);
        Assert.True(packed.Length < content.Length);
        Assert.Equal(content, Unpack(new BrotliStream(new MemoryStream(packed), CompressionMode.Decompress)));

        using var gzip = await Get("gzip");
        Assert.Equal(["gzip"], gzip.Content.Headers.ContentEncoding);
        Assert.Equal(content, Unpack(new GZipStream(await gzip.Content.ReadAsStreamAsync(ct), CompressionMode.Decompress)));

        // Each form has its own tag, and a tag only spares the form it belongs to.
        Assert.Equal(3, new[] { plain, brotli, gzip }.Select(response => response.Headers.ETag!.Tag).Distinct().Count());
        using var held = await Get("br", brotli.Headers.ETag);
        Assert.Equal(HttpStatusCode.NotModified, held.StatusCode);
        Assert.Equal(["Accept-Encoding"], held.Headers.Vary);
        Assert.Equal(brotli.Headers.ETag, held.Headers.ETag);
        using var other = await Get("br", plain.Headers.ETag);
        Assert.Equal(HttpStatusCode.OK, other.StatusCode);
        using var weakened = await Get("br", new EntityTagHeaderValue(brotli.Headers.ETag!.Tag, isWeak: true));
        Assert.Equal(HttpStatusCode.NotModified, weakened.StatusCode);

        static byte[] Unpack(Stream stream)
        {
            using var result = new MemoryStream();
            using (stream) stream.CopyTo(result);
            return result.ToArray();
        }
    }

    [Theory]
    [InlineData("", null)]
    [InlineData("br", "br")]
    [InlineData("gzip, br", "br")]
    [InlineData("br;q=0.5, gzip", "gzip")]
    [InlineData("br;q=0, gzip;q=0.1", "gzip")]
    [InlineData("deflate, zstd", null)]
    [InlineData("*", "br")]
    [InlineData("*;q=0, gzip", "gzip")]
    [InlineData("identity, br;q=0.5", null)]
    [InlineData("GZIP", "gzip")]
    public void The_encoding_that_the_browser_ranks_highest_is_chosen(string accepted, string? expected)
        => Assert.Equal(expected, UiEndpoints.ChooseEncoding(
            accepted.Length == 0 ? [] : Microsoft.Net.Http.Headers.StringWithQualityHeaderValue.ParseList([accepted]), ["br", "gzip"]));

    [Fact]
    public async Task The_admin_shell_serves_the_admin_bundle()
    {
        using var page = await _client.GetAsync("/api/reports/admin", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        var html = await page.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.Contains("src=\"/api/reports/ui/ir-admin.js\"", html);
        Assert.Contains("<interactive-report-admin>", html);
    }

    [Fact]
    public async Task The_packaged_pages_negotiate_Canadian_French()
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/reports/secured/view");
        request.Headers.AcceptLanguage.Add(new StringWithQualityHeaderValue("en", 0.5));
        request.Headers.AcceptLanguage.Add(new StringWithQualityHeaderValue("fr-CA", 0.9));
        using var page = await _client.SendAsync(request, TestContext.Current.CancellationToken);
        var html = await page.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, page.StatusCode);
        Assert.Contains("<html lang=\"fr-CA\">", html);
        Assert.Contains("Cette page nécessite JavaScript", html);

        using var adminRequest = new HttpRequestMessage(HttpMethod.Get, "/api/reports/admin");
        adminRequest.Headers.AcceptLanguage.Add(new StringWithQualityHeaderValue("fr"));
        using var admin = await _client.SendAsync(adminRequest, TestContext.Current.CancellationToken);
        var adminHtml = await admin.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.Contains("<html lang=\"fr-CA\">", adminHtml);
        Assert.Contains("<title>Administration des rapports enregistrés</title>", adminHtml);
    }

    [Fact]
    public async Task Disabled_pages_return_not_found()
    {
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ContentRootPath = _tempRoot,
            EnvironmentName = Environments.Development,
        });
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        builder.Configuration.AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["InteractiveReport:ViewerPagesEnabled"] = "false",
        });
        builder.Services.AddInteractiveReports(builder.Configuration);

        await using var app = builder.Build();
        app.MapInteractiveReportJson("/api/reports");
        await app.StartAsync(TestContext.Current.CancellationToken);
        var address = app.Services.GetRequiredService<IServer>()
            .Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        using var client = new HttpClient { BaseAddress = new Uri(address) };

        using var view = await client.GetAsync("/api/reports/1/view", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, view.StatusCode);
        using var admin = await client.GetAsync("/api/reports/admin", TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, admin.StatusCode);
        await app.StopAsync(TestContext.Current.CancellationToken);
    }
}
