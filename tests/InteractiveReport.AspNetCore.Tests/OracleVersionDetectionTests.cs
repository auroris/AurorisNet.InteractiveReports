using System.Data.Common;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.SavedReports;
using Microsoft.Extensions.Configuration;

namespace InteractiveReport.AspNetCore.Tests;

public sealed class OracleVersionDetectionTests
{
    [Fact]
    public void SetDetectedDialect_overrides_declared_dialect_resolution()
    {
        var connectionName = "CustomConn";
        var factories = new Dictionary<string, Func<IServiceProvider, DbConnection>>(StringComparer.OrdinalIgnoreCase);
        var declaredDialects = new Dictionary<string, ReportDialect>(StringComparer.OrdinalIgnoreCase)
        {
            [connectionName] = ReportDialect.Oracle,
        };
        var registry = new ReportConnectionRegistry(factories, declaredDialects, NullServices.Instance, new ConfigurationBuilder().Build());

        Assert.Equal(ReportDialect.Oracle, registry.ResolveDialect(connectionName));

        registry.SetDetectedDialect(connectionName, ReportDialect.Oracle11g);
        Assert.Equal(ReportDialect.Oracle11g, registry.ResolveDialect(connectionName));
    }

    [Fact]
    public void Public_schema_statements_use_deterministic_oracle_identifiers_for_long_table_names()
    {
        var config = new SavedReportStoreConfig(
            "Oracle11gConn",
            ReportDialect.Oracle11g,
            AutoCreate: true,
            TableName: "VERY_LONG_CUSTOM_SAVED_REPORT_PERSISTENCE_TABLE_NAME");

        var first = SqlSavedReportStore.SchemaStatements(config);
        var second = SqlSavedReportStore.SchemaStatements(config);

        Assert.Equal(first, second);
        Assert.Contains("VERY_LONG_CUSTOM_SAVE_9907_SEQ", first[1], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_SAVE_9907_TRG", first[2], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_9907_TITLE_UX", first[3], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_S_9907_SRC_UX", first[4], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_S_9907_DEF_UX", first[5], StringComparison.Ordinal);
    }

    private sealed class NullServices : IServiceProvider
    {
        public static readonly NullServices Instance = new();
        public object? GetService(Type serviceType) => null;
    }
}
