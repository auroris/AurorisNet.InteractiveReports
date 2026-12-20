using InteractiveReport.Core.Authorization;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.SavedReports;

namespace InteractiveReport.Core.Tests;

public sealed class Oracle11gStoreDdlTests
{
    [Theory]
    // Existing databases already hold objects under these names, so a name that fits is never shortened.
    [InlineData("IR_SAVED", "_SEQ", "IR_SAVED_SEQ")]
    [InlineData("INTERACTIVE_REPORT_SAVED", "_TRG", "INTERACTIVE_REPORT_SAVED_TRG")]
    [InlineData("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "_SEQ", "ABCDEFGHIJKLMNOPQRSTUVWXYZ_SEQ")]
    // One character more and the table name gives way to a digest, with the suffix kept whole.
    [InlineData("ABCDEFGHIJKLMNOPQRSTUVWXYZA", "_SEQ", "ABCDEFGHIJKLMNOPQRSTU_6339_SEQ")]
    [InlineData("INTERACTIVE_REPORT_SAVED", "_TITLE_UX", "INTERACTIVE_REPO_8E03_TITLE_UX")]
    [InlineData("INTERACTIVE_REPORT_SAVED", "_SRC_UX", "INTERACTIVE_REPORT_8E03_SRC_UX")]
    public void Oracle_identifiers_are_shortened_only_past_30_characters(string tableName, string suffix, string expected)
    {
        var identifier = SqlSavedReportStore.OracleIdentifier(tableName, suffix);

        Assert.Equal(expected, identifier);
        Assert.True(identifier.Length <= 30);
    }

    [Fact]
    public void A_suffix_that_leaves_no_room_for_the_shortened_table_name_is_refused()
    {
        const string table = "INTERACTIVE_REPORT_SAVED";
        var longest = "_" + new string('X', 23);
        var tooLong = "_" + new string('X', 24);

        // 24 characters leave one character of the table name, an underscore and the digest.
        Assert.Equal("I_8E03" + longest, SqlSavedReportStore.OracleIdentifier(table, longest));
        Assert.Equal(30, SqlSavedReportStore.OracleIdentifier(table, longest).Length);

        // One more and the name was "IR_8E03" plus the suffix: 32 characters, which Oracle 11g refuses.
        var error = Assert.Throws<ArgumentException>(() => SqlSavedReportStore.OracleIdentifier(table, tooLong));
        Assert.Equal("suffix", error.ParamName);
        Assert.Contains("at most 24 characters", error.Message);

        // A name that fits whole is still returned as it is, whatever the suffix's length.
        Assert.Equal("T" + tooLong, SqlSavedReportStore.OracleIdentifier("T", tooLong));
    }

    [Fact]
    public void Title_index_name_is_capped_on_oracle()
    {
        var longTable = "A_VERY_LONG_TABLE_NAME_THAT_WOULD_OVERFLOW_30_BYTES";
        var oracleIndex = SqlSavedReportStore.TitleIndexName(longTable, ReportDialect.Oracle11g);
        var sqlServerIndex = SqlSavedReportStore.TitleIndexName(longTable, ReportDialect.SqlServer);

        Assert.True(oracleIndex.Length <= 30);
        Assert.True(sqlServerIndex.Length > 30);
    }

    [Theory]
    [InlineData("VERY_LONG_CUSTOM_SAVED_REPORT_PERSISTENCE_TABLE_NAME", "_TITLE_UX", "VERY_LONG_CUSTOM_9907_TITLE_UX")]
    [InlineData("VERY_LONG_CUSTOM_SAVED_REPORT_PERSISTENCE_TABLE_NAME", "_SRC_UX", "VERY_LONG_CUSTOM_S_9907_SRC_UX")]
    [InlineData("VERY_LONG_CUSTOM_SAVED_REPORT_PERSISTENCE_TABLE_NAME", "_DEF_UX", "VERY_LONG_CUSTOM_S_9907_DEF_UX")]
    [InlineData("VERY_LONG_CUSTOM_SAVED_REPORT_PERSISTENCE_TABLE_NAME", "_SEQ", "VERY_LONG_CUSTOM_SAVE_9907_SEQ")]
    [InlineData("VERY_LONG_CUSTOM_SAVED_REPORT_PERSISTENCE_TABLE_NAME", "_TRG", "VERY_LONG_CUSTOM_SAVE_9907_TRG")]
    public void Oracle_identifier_digest_is_deterministic_across_restarts_and_case_folded(
        string tableName,
        string suffix,
        string expected)
    {
        Assert.Equal(expected, SqlSavedReportStore.OracleIdentifier(tableName, suffix));

        // Mixed-case input produces the same 4-character uppercase SHA-256 hex digest.
        var mixedIdentifier = SqlSavedReportStore.OracleIdentifier(tableName.ToLowerInvariant(), suffix);
        Assert.Equal(expected.Length, mixedIdentifier.Length);
        Assert.Contains("_9907", mixedIdentifier, StringComparison.Ordinal);
    }

    [Fact]
    public void Oracle11g_schema_statements_for_long_table_names_are_deterministic()
    {
        var config = new SavedReportStoreConfig(
            "Oracle11gConn",
            ReportDialect.Oracle11g,
            AutoCreate: true,
            TableName: "VERY_LONG_CUSTOM_SAVED_REPORT_PERSISTENCE_TABLE_NAME");

        var statements = SqlSavedReportStore.SchemaStatements(config);

        // The names come from a digest of the table name, never from process state.
        Assert.Equal(statements, SqlSavedReportStore.SchemaStatements(config));
        Assert.Contains("VERY_LONG_CUSTOM_SAVE_9907_SEQ", statements[1], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_SAVE_9907_TRG", statements[2], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_9907_TITLE_UX", statements[3], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_S_9907_SRC_UX", statements[4], StringComparison.Ordinal);
        Assert.Contains("VERY_LONG_CUSTOM_S_9907_DEF_UX", statements[5], StringComparison.Ordinal);
    }

    [Fact]
    public void Saved_reports_table_ddl_for_oracle11g_does_not_use_identity_clause()
    {
        var config = new SavedReportStoreConfig("Oracle11gConn", ReportDialect.Oracle11g, AutoCreate: true, TableName: "IR_SAVED");

        var ddl = SqlSavedReportStore.SchemaStatements(config)[0];

        Assert.Contains("ID           NUMBER(19) PRIMARY KEY", ddl);
        Assert.DoesNotContain("GENERATED BY DEFAULT AS IDENTITY", ddl);
    }

    [Fact]
    public void Saved_reports_table_ddl_for_oracle_modern_uses_identity_clause()
    {
        var config = new SavedReportStoreConfig("OracleModernConn", ReportDialect.Oracle, AutoCreate: true, TableName: "IR_SAVED");

        var ddl = SqlSavedReportStore.SchemaStatements(config)[0];

        Assert.Contains("GENERATED BY DEFAULT AS IDENTITY", ddl);
    }

    [Fact]
    public void Administrator_store_table_ddl_supports_oracle11g()
    {
        var config = new AdministratorStoreConfig("Oracle11gConn", ReportDialect.Oracle11g, AutoCreate: true, TableName: "IR_ADMINS");

        var ddl = Assert.Single(SqlAdministratorStore.SchemaStatements(config));

        Assert.Contains("CREATE TABLE \"IR_ADMINS\"", ddl);
        Assert.Contains("IDENTITY_VALUE VARCHAR2(400 CHAR) PRIMARY KEY", ddl);
    }
}
