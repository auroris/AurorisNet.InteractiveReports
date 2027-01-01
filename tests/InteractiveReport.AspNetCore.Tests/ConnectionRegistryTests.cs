using System.Data.Common;
using InteractiveReport.Core.Definitions;
using InteractiveReport.Core.Model;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace InteractiveReport.AspNetCore.Tests;

/// <summary>
/// dataSource resolution: '=' discriminates a literal connection string from a
/// ConnectionStrings name, the provider ladder is explicit token → _ProviderName
/// companion → precise error, and resolved entries become content-addressed
/// synthetic connections whose name (and therefore schema-cache identity) shifts
/// when the underlying configuration changes.
/// </summary>
public sealed class ConnectionRegistryTests
{
    [Fact]
    public void Literal_data_sources_resolve_with_an_explicit_provider()
    {
        var registry = Registry();

        var (name, dialect) = registry.ResolveDataSource("Report 'orders'", "Data Source=:memory:", "sqlite");

        Assert.StartsWith("__ir:ds:", name);
        Assert.Equal(ReportDialect.Sqlite, dialect);
        using var connection = registry.CreateConnection(name);
        Assert.IsType<SqliteConnection>(connection);
        Assert.Equal("Data Source=:memory:", connection.ConnectionString);
    }

    [Fact]
    public void Named_data_sources_read_ConnectionStrings_and_its_provider_companion()
    {
        var registry = Registry(
            ("ConnectionStrings:AppDb", "Data Source=app.db"),
            ("ConnectionStrings:AppDb_ProviderName", "Microsoft.Data.Sqlite"));

        var (name, dialect) = registry.ResolveDataSource("Report 'orders'", "AppDb", provider: null);

        Assert.Equal(ReportDialect.Sqlite, dialect);
        using var connection = registry.CreateConnection(name);
        Assert.Equal("Data Source=app.db", connection.ConnectionString);
    }

    [Fact]
    public void A_missing_ConnectionStrings_name_is_never_treated_as_a_literal()
    {
        var error = Assert.Throws<InvalidOperationException>(() =>
            Registry().ResolveDataSource("Report 'orders'", "umbracoDbDSN", provider: null));

        Assert.Contains("ConnectionStrings:umbracoDbDSN", error.Message);
        Assert.Contains("Report 'orders'", error.Message);
    }

    [Fact]
    public void A_literal_without_a_provider_lists_the_tokens()
    {
        var error = Assert.Throws<InvalidOperationException>(() =>
            Registry().ResolveDataSource("Report 'orders'", "Data Source=app.db", provider: null));

        Assert.Contains("sqlite, sqlServer, postgres, oracle", error.Message);
        Assert.DoesNotContain("_ProviderName", error.Message);
    }

    [Fact]
    public void A_named_source_without_provider_information_suggests_the_companion_entry()
    {
        var registry = Registry(("ConnectionStrings:AppDb", "Data Source=app.db"));

        var error = Assert.Throws<InvalidOperationException>(() =>
            registry.ResolveDataSource("Report 'orders'", "AppDb", provider: null));

        Assert.Contains("AppDb_ProviderName", error.Message);
    }

    [Fact]
    public void An_unrecognized_provider_companion_lists_the_supported_invariants()
    {
        var registry = Registry(
            ("ConnectionStrings:AppDb", "Data Source=app.db"),
            ("ConnectionStrings:AppDb_ProviderName", "MySql.Data.MySqlClient"));

        var error = Assert.Throws<InvalidOperationException>(() =>
            registry.ResolveDataSource("Report 'orders'", "AppDb", provider: null));

        Assert.Contains("MySql.Data.MySqlClient", error.Message);
        Assert.Contains("Microsoft.Data.SqlClient", error.Message);
    }

    [Fact]
    public void An_explicit_provider_overrides_the_companion_entry()
    {
        var registry = Registry(
            ("ConnectionStrings:AppDb", "Data Source=app.db"),
            ("ConnectionStrings:AppDb_ProviderName", "MySql.Data.MySqlClient"));

        var (_, dialect) = registry.ResolveDataSource("Report 'orders'", "AppDb", "sqlite");

        Assert.Equal(ReportDialect.Sqlite, dialect);
    }

    [Fact]
    public void Synthetic_names_are_stable_for_identical_sources_and_shift_when_configuration_changes()
    {
        var source = new Dictionary<string, string?> { ["ConnectionStrings:AppDb"] = "Data Source=one.db" };
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(source).Build();
        var registry = Registry(configuration);

        var (first, _) = registry.ResolveDataSource("Report 'a'", "AppDb", "sqlite");
        var (again, _) = registry.ResolveDataSource("Report 'b'", "AppDb", "sqlite");
        Assert.Equal(first, again);

        // A configuration edit re-addresses the source; the old entry stays valid for
        // in-flight requests, and the new name rolls the schema-cache identity.
        configuration["ConnectionStrings:AppDb"] = "Data Source=two.db";
        var (shifted, _) = registry.ResolveDataSource("Report 'a'", "AppDb", "sqlite");
        Assert.NotEqual(first, shifted);
        using var old = registry.CreateConnection(first);
        Assert.Equal("Data Source=one.db", old.ConnectionString);
        using var fresh = registry.CreateConnection(shifted);
        Assert.Equal("Data Source=two.db", fresh.ConnectionString);
    }

    [Fact]
    public void Unknown_connection_names_mention_both_registration_paths()
    {
        var error = Assert.Throws<InvalidOperationException>(() => Registry().CreateConnection("ghost"));

        Assert.Contains("AddConnection(\"ghost\"", error.Message);
        Assert.Contains("dataSource", error.Message);
    }

    [Fact]
    public async Task Text_options_follow_the_connection_onto_its_definitions()
    {
        var common = new SqliteTextOptions { FoldFunction = "fold", Collation = "ORDER_FR" };
        var own = new SqliteTextOptions { Collation = "ORDER_EN" };
        var services = new ServiceCollection();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["InteractiveReport:Reports:common:Connection"] = "common",
            ["InteractiveReport:Reports:common:Sql"] = "SELECT 1 AS X",
            ["InteractiveReport:Reports:common:SqliteText:FoldFunction"] = "configured",
            ["InteractiveReport:Reports:own:Connection"] = "own",
            ["InteractiveReport:Reports:own:Sql"] = "SELECT 1 AS X",
            ["InteractiveReport:Reports:other:Connection"] = "other",
            ["InteractiveReport:Reports:other:Sql"] = "SELECT 1 AS X",
            ["InteractiveReport:Reports:source:DataSource"] = "Data Source=:memory:",
            ["InteractiveReport:Reports:source:Provider"] = "sqlite",
            ["InteractiveReport:Reports:source:Sql"] = "SELECT 1 AS X",
            ["InteractiveReport:SavedReports:Connection"] = "common",
        }).Build();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddInteractiveReports(configuration)
            .UseSqliteText(common)
            .UseSqliteText("OWN", own)
            .AddConnection("common", _ => new SqliteConnection("Data Source=:memory:"))
            .AddConnection("own", _ => new SqliteConnection("Data Source=:memory:"))
            .AddConnection("other", _ => new SqliteConnection("Data Source=:memory:"), ReportDialect.Postgres);
        await using var provider = services.BuildServiceProvider();
        var store = provider.GetRequiredService<IReportDefinitionStore>();

        async Task<SqliteTextOptions?> Text(string name)
            => (await store.Find(name, TestContext.Current.CancellationToken))!.SqliteText;
        Assert.Equal(common, await Text("common"));
        Assert.Equal(own, await Text("own"));
        Assert.Null(await Text("other"));
        Assert.Null(await Text("source"));
        Assert.Equal(common, await Text("__saved-reports"));
    }

    [Fact]
    public void Text_options_for_a_connection_that_does_not_exist_are_refused()
    {
        var error = Assert.Throws<InvalidOperationException>(() => new ReportConnectionRegistry(
            new Dictionary<string, Func<IServiceProvider, DbConnection>>(StringComparer.OrdinalIgnoreCase),
            new Dictionary<string, ReportDialect>(StringComparer.OrdinalIgnoreCase),
            NullServices.Instance,
            new ConfigurationBuilder().Build(),
            sqliteTextByConnection: new Dictionary<string, SqliteTextOptions> { ["ghost"] = new() { Collation = "C" } }));
        Assert.Contains("'ghost'", error.Message);
    }

    [Fact]
    public void Store_config_requires_a_named_connection_or_data_source_and_applies_the_prefix()
    {
        var factories = new Dictionary<string, Func<IServiceProvider, DbConnection>>(StringComparer.OrdinalIgnoreCase)
        {
            ["reports"] = _ => new SqliteConnection("Data Source=:memory:"),
        };
        var registry = new ReportConnectionRegistry(
            factories,
            new Dictionary<string, ReportDialect>(StringComparer.OrdinalIgnoreCase),
            NullServices.Instance,
            new ConfigurationBuilder().Build());

        var missing = Assert.Throws<InvalidOperationException>(() =>
            registry.ResolveStoreConfig(new SavedReportsOptions()));
        Assert.Contains("Saved-report storage is not configured", missing.Message);
        Assert.Contains("SavedReports:DataSource", missing.Message);

        var named = registry.ResolveStoreConfig(new SavedReportsOptions
        {
            Connection = "reports",
            TablePrefix = "APP_",
        });
        Assert.Equal("reports", named.ConnectionName);
        Assert.Equal(ReportDialect.Sqlite, named.Dialect);   // sniffed
        Assert.Equal("APP_IR_SAVED_REPORTS", named.TableName);

        var viaDataSource = registry.ResolveStoreConfig(new SavedReportsOptions
        {
            DataSource = "Data Source=saved.db",
            Provider = "sqlite",
            TableName = "SAVED",
        });
        Assert.StartsWith("__ir:ds:", viaDataSource.ConnectionName);
        Assert.Equal(ReportDialect.Sqlite, viaDataSource.Dialect);
        Assert.Equal("SAVED", viaDataSource.TableName);

        var invalidPrefix = Assert.Throws<InvalidOperationException>(() =>
            registry.ResolveStoreConfig(new SavedReportsOptions
            {
                Connection = "reports",
                TablePrefix = "bad prefix ",
            }));
        Assert.Contains("plain identifier", invalidPrefix.Message);

        var both = Assert.Throws<InvalidOperationException>(() => registry.ResolveStoreConfig(
            new SavedReportsOptions { DataSource = "Data Source=x.db", Connection = "reports" }));
        Assert.Contains("not both", both.Message);
    }

    private static ReportConnectionRegistry Registry(params (string Key, string Value)[] configuration)
        => Registry(new ConfigurationBuilder()
            .AddInMemoryCollection(configuration.ToDictionary(p => p.Key, p => (string?)p.Value))
            .Build());

    private static ReportConnectionRegistry Registry(IConfiguration configuration)
        => new(
            new Dictionary<string, Func<IServiceProvider, DbConnection>>(StringComparer.OrdinalIgnoreCase),
            new Dictionary<string, ReportDialect>(StringComparer.OrdinalIgnoreCase),
            NullServices.Instance,
            configuration);

    private sealed class NullServices : IServiceProvider
    {
        public static readonly NullServices Instance = new();
        public object? GetService(Type serviceType) => null;
    }
}
