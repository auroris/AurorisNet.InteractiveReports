using System.Data.Common;
using System.Globalization;
using System.Text;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using Microsoft.Data.Sqlite;
using static InteractiveReport.Core.Tests.TestFixtures;

namespace InteractiveReport.Core.Tests;

/// <summary>
/// The host's text function and collation, run against rows. The factory registers both, as an application
/// does, and the collation holds letters that differ only in case or accent equal, which is the case that
/// could break groups apart.
/// </summary>
public sealed class SqliteTextOptionsTests : IReportConnectionFactory, IDisposable
{
    private static readonly IReadOnlyDictionary<string, object?> NoParams = new Dictionary<string, object?>();
    private static readonly SqliteTextOptions French = new() { FoldFunction = "test_fold", Collation = "TEST_ORDER" };

    private readonly string _connectionString =
        $"Data Source=ir-language-{Guid.NewGuid():n};Mode=Memory;Cache=Shared";
    private readonly SqliteConnection _keepAlive;
    private readonly ReportExecutor _executor;

    public SqliteTextOptionsTests()
    {
        _keepAlive = new SqliteConnection(_connectionString);
        _keepAlive.Open();
        using var command = _keepAlive.CreateCommand();
        command.CommandText =
            "CREATE TABLE PLACES (ID INTEGER PRIMARY KEY, NAME TEXT, NEEDLE TEXT);"
            + "INSERT INTO PLACES VALUES"
            + " (1, 'Zoo', 'zoo'), (2, 'École de vol', 'ecole'), (3, 'abri', 'x'), (4, 'Édifice 9', 'édifice'),"
            + " (5, 'école primaire', 'École'), (6, 'Abri', 'x'), (7, 'Étang_1', '_'), (8, NULL, 'x'), (9, 'abri', 'x');";
        command.ExecuteNonQuery();
        _executor = new ReportExecutor(this, new SchemaCache());
    }

    public DbConnection CreateConnection(string name)
    {
        var connection = new SqliteConnection(_connectionString);
        connection.CreateFunction("test_fold", (string? text) => text is null ? null : Fold(text), isDeterministic: true);
        connection.CreateCollation("TEST_ORDER", (left, right) => string.CompareOrdinal(Fold(left), Fold(right)));
        return connection;
    }

    public void Dispose() => _keepAlive.Dispose();

    private static string Fold(string text)
        => string.Concat(text.Normalize(NormalizationForm.FormD)
            .Where(c => CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark)).ToLowerInvariant();

    private static ReportDefinition Definition(SqliteTextOptions? text) => new()
    {
        Name = "places",
        Connection = "Places",
        Dialect = ReportDialect.Sqlite,
        Sql = "SELECT ID, NAME, COALESCE(NAME, '') AS SHOWN FROM PLACES",
        SqliteText = text,
    };

    private async Task<List<long>> Ids(SqliteTextOptions? text, StageLayer layer, string? search = null)
    {
        var definition = Definition(text);
        // Only the filter that names it reads this column, so that it cannot answer a search.
        if (layer.Filters?[0].Expr.Contains("NEEDLE") == true) definition.Sql = "SELECT ID, NAME, NEEDLE FROM PLACES";
        var result = await _executor.Query(
            definition, Doc(source: layer, search: search), NoParams, TestContext.Current.CancellationToken);
        return result.Rows.Select(row => Convert.ToInt64(row["ID"])).ToList();
    }

    private static StageLayer ById(string? filter = null) => new()
    {
        Sorts = [new SortRule { Col = "ID" }],
        Filters = filter is null ? null : [Filter(filter)],
    };

    [Theory]
    [InlineData("ecole")]
    [InlineData("École")]
    [InlineData("ÉCOLE")]
    public async Task Search_folds_the_column_and_the_typed_text(string search)
        => Assert.Equal([2L, 5L], await Ids(French, ById(), search));

    [Theory]
    [InlineData("CONTAINS(NAME, 'ecole')", new long[] { 2, 5 })]
    [InlineData("CONTAINS(SHOWN, 'ECOLE')", new long[] { 2, 5 })]
    [InlineData("STARTS_WITH(NAME, 'edif')", new long[] { 4 })]
    [InlineData("ENDS_WITH(NAME, 'PRIMAIRÉ')", new long[] { 5 })]
    [InlineData("WILDCARD_MATCH(NAME, 'e*_1')", new long[] { 7 })]
    [InlineData("CONTAINS(NAME, NEEDLE)", new long[] { 1, 2, 4, 5, 7 })]
    [InlineData("LOWER(NAME) = LOWER('ecole de vol')", new long[] { 2 })]
    [InlineData("UPPER(NAME) <> UPPER('ABRI')", new long[] { 1, 2, 4, 5, 7 })]
    // Every other use of a text function or comparison keeps its own meaning.
    [InlineData("NAME = 'ecole de vol'", new long[] { })]
    [InlineData("LOWER(NAME) = 'abri'", new long[] { 3, 6, 9 })]
    [InlineData("LOWER(NAME) = 'ecole primaire'", new long[] { })]
    public async Task Filters_that_ignore_case_fold_both_sides(string filter, long[] expected)
        => Assert.Equal(expected, await Ids(French, ById(filter)));

    [Fact]
    public async Task Text_columns_are_ordered_by_the_collation()
    {
        Assert.Equal([8L, 6L, 3L, 9L, 2L, 5L, 4L, 7L, 1L],
            await Ids(French, new StageLayer { Sorts = [new SortRule { Col = "NAME" }, new SortRule { Col = "ID" }] }));
        Assert.Equal([1L, 7L, 4L, 5L, 2L, 3L, 9L, 6L, 8L],
            await Ids(French, new StageLayer
            {
                Sorts = [new SortRule { Col = "NAME", Dir = SortDir.Desc }, new SortRule { Col = "ID" }],
            }));
        Assert.Equal(8L, (await Ids(French, new StageLayer
        {
            Sorts = [new SortRule { Col = "NAME", Nulls = NullPlacement.Last }],
        }))[^1]);
        // Numbers are not text.
        Assert.Equal([9L, 8L, 7L, 6L, 5L, 4L, 3L, 2L, 1L],
            await Ids(French, new StageLayer { Sorts = [new SortRule { Col = "ID", Dir = SortDir.Desc }] }));
    }

    [Fact]
    public async Task Groups_and_distinct_values_stay_exact_and_take_the_new_order()
    {
        var token = TestContext.Current.CancellationToken;
        var grouped = await _executor.Query(Definition(French), Doc(tail: [Group(["NAME"])]), NoParams, token);
        Assert.Equal(
            [null, "Abri", "abri", "École de vol", "école primaire", "Édifice 9", "Étang_1", "Zoo"],
            grouped.Rows.Select(row => row["NAME"]));
        Assert.Equal(2L, grouped.Rows[2]["__count"]);

        foreach (var column in new[] { "NAME", "SHOWN" })
        {
            var values = await _executor.Lov(Definition(French), new ReportLovRequest
            {
                Document = new ReportState(), Table = "definition", Column = column, Search = "é",
            }, NoParams, token);
            Assert.Equal(["École de vol", "école primaire", "Édifice 9", "Étang_1"], values.Items);
        }
        var all = await _executor.Lov(Definition(French), new ReportLovRequest
        {
            Document = new ReportState(), Table = "definition", Column = "NAME",
        }, NoParams, token);
        Assert.Equal(8, all.Items.Count);
    }

    [Fact]
    public async Task A_control_break_keeps_values_that_the_collation_holds_equal_in_one_piece_each()
    {
        var result = await _executor.Query(
            Definition(French),
            Doc(source: new StageLayer { Breaks = ["NAME"], Sorts = [new SortRule { Col = "ID" }], Filters = [Filter("CONTAINS(NAME, 'abri')")] }),
            NoParams,
            TestContext.Current.CancellationToken);
        Assert.Equal([6L, 3L, 9L], result.Rows.Select(row => row["ID"]));
        Assert.Equal([1L, 2L], result.BreakTotals.Select(total => total.Rows));
    }

    [Fact]
    public async Task Without_the_options_nothing_changes()
    {
        Assert.Empty(await Ids(null, ById(), "ecole"));
        Assert.Equal([8L, 6L, 1L, 3L, 9L, 2L, 4L, 7L, 5L],
            await Ids(null, new StageLayer { Sorts = [new SortRule { Col = "NAME" }, new SortRule { Col = "ID" }] }));
        // Another dialect never sees SQLite's options.
        Assert.Null(new ReportDefinition { Dialect = ReportDialect.Postgres, SqliteText = French }.EffectiveSqliteText);
    }

    [Theory]
    [InlineData("")]
    [InlineData("1fold")]
    [InlineData("fold(x)")]
    [InlineData("fold\n")]
    [InlineData("pliée")]
    public void Names_must_be_plain_identifiers(string name)
    {
        Assert.Throws<ArgumentException>(() => new SqliteTextOptions { FoldFunction = name });
        Assert.Throws<ArgumentException>(() => new SqliteTextOptions { Collation = name });
    }
}
