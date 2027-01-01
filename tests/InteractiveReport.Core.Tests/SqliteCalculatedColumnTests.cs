using System.Data.Common;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using InteractiveReport.Core.Validation;
using Microsoft.Data.Sqlite;
using static InteractiveReport.Core.Tests.TestFixtures;

namespace InteractiveReport.Core.Tests;

/// <summary>
/// SQLite gives a calculated column no type. Such a column must still take part in search, in the
/// value picker and in the text functions, and a definition can declare what it holds.
/// </summary>
public sealed class SqliteCalculatedColumnTests : IReportConnectionFactory, IDisposable
{
    private const string Sql =
        "SELECT ID, COALESCE(NICKNAME, NAME) AS SHOWN, PRICE * QTY AS TOTAL, CODE, POSTED_AT FROM ITEMS";

    private static readonly IReadOnlyDictionary<string, object?> NoParams = new Dictionary<string, object?>();

    private readonly string _connectionString =
        $"Data Source=ir-calc-{Guid.NewGuid():n};Mode=Memory;Cache=Shared";
    private readonly SqliteConnection _keepAlive;
    private readonly ReportExecutor _executor;

    public SqliteCalculatedColumnTests()
    {
        _keepAlive = new SqliteConnection(_connectionString);
        _keepAlive.Open();
        using var command = _keepAlive.CreateCommand();
        command.CommandText =
            "CREATE TABLE ITEMS (ID INTEGER PRIMARY KEY, NAME TEXT, NICKNAME TEXT, PRICE REAL, QTY INTEGER, CODE INTEGER, POSTED_AT TEXT, PHOTO BLOB);"
            + "INSERT INTO ITEMS VALUES"
            + " (1, 'Alice Martin', NULL, 2.5, 2, 7805551234, '2026-12-31T22:09:25.8668203Z', NULL),"
            + " (2, 'Robert Roy', 'Bob', 10, 1, 7805559999, '2026-12-30T09:00:00Z', NULL),"
            + " (3, 'Chloe Côté', '100%', 9, 1, 5065550000, '2026-12-31T08:00:00Z', NULL);";
        command.ExecuteNonQuery();
        _executor = new ReportExecutor(this, new SchemaCache());
    }

    public DbConnection CreateConnection(string name) => new SqliteConnection(_connectionString);

    public void Dispose() => _keepAlive.Dispose();

    private static ReportDefinition Definition(params (string Column, string Type)[] types) => new()
    {
        Name = "items",
        Connection = "Items",
        Dialect = ReportDialect.Sqlite,
        Sql = Sql,
        Columns = types.Length == 0 ? null : types.ToDictionary(
            entry => entry.Column,
            entry => new ReportColumnOverride { Type = entry.Type }),
    };

    private async Task<List<long>> Ids(ReportDefinition definition, string? filter = null, string? search = null)
    {
        var layer = new StageLayer { Sorts = [new SortRule { Col = "ID" }] };
        if (filter is not null) layer.Filters = [Filter(filter)];
        var result = await _executor.Query(
            definition, Doc(source: layer, search: search), NoParams, TestContext.Current.CancellationToken);
        return result.Rows.Select(row => Convert.ToInt64(row["ID"])).ToList();
    }

    private Task<ReportLovResult> Lov(ReportDefinition definition, string column, string? search = null)
        => _executor.Lov(definition, new ReportLovRequest
        {
            Document = new ReportState(),
            Table = "definition",
            Column = column,
            Search = search,
        }, NoParams, TestContext.Current.CancellationToken);

    [Fact]
    public async Task Search_covers_a_calculated_column()
    {
        Assert.Equal([1L], await Ids(Definition(), search: "martin"));
        Assert.Equal([2L], await Ids(Definition(), search: "BOB"));
        Assert.Equal([3L], await Ids(Definition(), search: "%"));
        Assert.Empty(await Ids(Definition(), search: "zzzzzz"));
    }

    [Fact]
    public async Task A_report_of_calculated_columns_only_is_searched_and_not_returned_whole()
    {
        var definition = Definition();
        definition.Sql = "SELECT ID + 0 AS ID, COALESCE(NICKNAME, NAME) AS SHOWN FROM ITEMS";
        Assert.Empty(await Ids(definition, search: "zzzzzz"));
        Assert.Equal([2L], await Ids(definition, search: "bob"));
    }

    [Theory]
    [InlineData("CONTAINS(SHOWN, 'mart')", new long[] { 1 })]
    [InlineData("STARTS_WITH(SHOWN, 'b')", new long[] { 2 })]
    [InlineData("WILDCARD_MATCH(SHOWN, '*%')", new long[] { 3 })]
    [InlineData("LOWER(SHOWN) = LOWER('Bob')", new long[] { 2 })]
    [InlineData("SHOWN = 'Bob'", new long[] { 2 })]
    [InlineData("IN_LIST(SHOWN, 'Bob', '100%')", new long[] { 2, 3 })]
    // The product is a number in the file. Text needs it as text, and a comparison with a number does not.
    [InlineData("LOWER(TOTAL) = LOWER('10.0')", new long[] { 2 })]
    [InlineData("TOTAL = '10.0'", new long[] { 2 })]
    [InlineData("TOTAL > 5", new long[] { 2, 3 })]
    [InlineData("TOTAL BETWEEN 9 AND 10", new long[] { 2, 3 })]
    [InlineData("TOTAL IS NULL", new long[] { })]
    [InlineData("TOTAL = TOTAL", new long[] { 1, 2, 3 })]
    public async Task Filters_use_a_calculated_column(string filter, long[] expected)
        => Assert.Equal(expected, await Ids(Definition(), filter));

    [Fact]
    public async Task The_value_picker_offers_the_text_that_a_filter_compares()
    {
        var names = await Lov(Definition(), "SHOWN");
        Assert.Equal("text", names.Type);
        Assert.Equal(["100%", "Alice Martin", "Bob"], names.Items);
        Assert.Equal(["Bob"], (await Lov(Definition(), "SHOWN", "BO")).Items);

        // The stored order is the numbers' own: 5, 9, 10.
        var totals = await Lov(Definition(), "TOTAL");
        Assert.Equal(["5.0", "9.0", "10.0"], totals.Items);
        foreach (var value in totals.Items)
            Assert.Single(await Ids(Definition(), $"LOWER(TOTAL) = LOWER('{value}')"));
    }

    [Fact]
    public async Task The_schema_reports_text_for_a_calculated_column_and_other_for_a_binary_one()
    {
        var definition = Definition();
        definition.Sql = "SELECT COALESCE(NICKNAME, NAME) AS SHOWN, PHOTO FROM ITEMS";
        var schema = await _executor.GetSchema(definition, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["text", "other"], schema.Select(column => column.KindName));
    }

    [Fact]
    public async Task A_declared_type_decides_what_a_column_offers()
    {
        var definition = Definition(("total", "Number"), ("CODE", "text"), ("POSTED_AT", "date"));
        var schema = await _executor.GetSchema(definition, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["number", "text", "number", "text", "date"], schema.Select(column => column.KindName));

        // A number takes arithmetic and aggregates, and stays out of the text search.
        Assert.Equal([2L], await Ids(definition, "TOTAL * 2 = 20"));
        Assert.Empty(await Ids(definition, search: "10.0"));
        var result = await _executor.Query(
            definition,
            Doc(source: new StageLayer { Aggregates = [new AggregateRule { Col = "TOTAL", Fn = AggregateFn.Sum }] }),
            NoParams,
            TestContext.Current.CancellationToken);
        Assert.Equal(24d, result.Aggregates["TOTAL"]["sum"]);

        // An integer declared as text is searched, and equals the digits a reader types.
        Assert.Equal([1L, 2L], await Ids(definition, search: "780555"));
        Assert.Equal([1L], await Ids(definition, "CODE = '7805551234'"));

        // A date stored as text takes date filters.
        Assert.Equal([1L, 3L], await Ids(definition, "DATE_TRUNC('DAY', POSTED_AT) = TO_DATE('2026-12-31')"));
    }

    [Fact]
    public async Task A_changed_declaration_is_discovered_again()
    {
        var token = TestContext.Current.CancellationToken;
        Assert.Equal("text", (await _executor.GetSchema(Definition(), NoParams, token)).Lookup["TOTAL"].KindName);
        Assert.Equal("number",
            (await _executor.GetSchema(Definition(("TOTAL", "number")), NoParams, token)).Lookup["TOTAL"].KindName);
    }

    [Fact]
    public async Task A_grouped_extreme_of_a_calculated_column_is_still_compared_as_text()
    {
        var group = Group(["CODE"], [new MetricRule { Id = "ir1", Col = "TOTAL", Fn = AggregateFn.Max }],
            new StageLayer { Filters = [Filter("ir1 = '10.0'")] });
        var result = await _executor.Query(
            Definition(), Doc(tail: [group]), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(7805559999L, Assert.Single(result.Rows)["CODE"]);
    }

    [Fact]
    public async Task Two_calculated_columns_are_compared_by_their_stored_values()
    {
        var definition = Definition();
        definition.Sql = "SELECT ID, QTY * 1 AS WHOLE, QTY * 1.0 AS FRACTION FROM ITEMS";
        Assert.Equal([1L, 2L, 3L], await Ids(definition, "WHOLE = FRACTION"));
    }
}
