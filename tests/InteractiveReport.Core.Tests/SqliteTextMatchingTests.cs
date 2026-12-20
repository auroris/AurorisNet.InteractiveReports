using System.Data.Common;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using Microsoft.Data.Sqlite;
using static InteractiveReport.Core.Tests.TestFixtures;

namespace InteractiveReport.Core.Tests;

/// <summary>
/// Text matching executed against rows, not only compiled: the text predicates, the toolbar
/// search and the list-of-values search must treat <c>%</c>, <c>_</c> and <c>\</c> in user text
/// as themselves. A wrong escape returns the wrong rows without any error, so the golden SQL
/// tests cannot catch it. Each metacharacter row has a neighbour that only a wildcard would match.
/// </summary>
public sealed class SqliteTextMatchingTests : IReportConnectionFactory, IDisposable
{
    private static readonly IReadOnlyDictionary<string, object?> NoParams = new Dictionary<string, object?>();

    private readonly string _connectionString =
        $"Data Source=ir-text-{Guid.NewGuid():n};Mode=Memory;Cache=Shared";
    private readonly SqliteConnection _keepAlive;
    private readonly ReportExecutor _executor;

    public SqliteTextMatchingTests()
    {
        _keepAlive = new SqliteConnection(_connectionString);
        _keepAlive.Open();
        using var command = _keepAlive.CreateCommand();
        command.CommandText =
            "CREATE TABLE WORDS (ID INTEGER PRIMARY KEY, V TEXT NOT NULL, NEEDLE TEXT NOT NULL);"
            + "INSERT INTO WORDS (ID, V, NEEDLE) VALUES"
            + " (1, '100%', '%'),"
            + " (2, '100x', '%'),"
            + " (3, 'a_b', '_'),"
            + " (4, 'axb', '_'),"
            + " (5, 'back\\slash', '\\'),"
            + " (6, 'backXslash', '\\'),"
            + " (7, 'café', 'none'),"
            + " (8, 'École', 'none');";
        command.ExecuteNonQuery();
        _executor = new ReportExecutor(this, new SchemaCache());
    }

    public DbConnection CreateConnection(string name) => new SqliteConnection(_connectionString);

    public void Dispose() => _keepAlive.Dispose();

    private static ReportDefinition Definition(string sql = "SELECT ID, V FROM WORDS") => new()
    {
        Name = "words",
        Connection = "Words",
        Dialect = ReportDialect.Sqlite,
        Sql = sql,
    };

    private async Task<List<long>> Ids(ReportDefinition definition, string? filter = null, string? search = null)
    {
        var layer = new StageLayer { Sorts = [new SortRule { Col = "ID" }] };
        if (filter is not null) layer.Filters = [Filter(filter)];
        var result = await _executor.Query(
            definition,
            Doc(source: layer, search: search),
            NoParams,
            TestContext.Current.CancellationToken);
        return result.Rows.Select(row => Convert.ToInt64(row["ID"])).ToList();
    }

    [Theory]
    [InlineData("CONTAINS(V, '%')", new long[] { 1 })]
    [InlineData("CONTAINS(V, '0%')", new long[] { 1 })]
    [InlineData("CONTAINS(V, '_')", new long[] { 3 })]
    [InlineData("STARTS_WITH(V, 'a_')", new long[] { 3 })]
    [InlineData("ENDS_WITH(V, '\\slash')", new long[] { 5 })]
    [InlineData("WILDCARD_MATCH(V, '1*%')", new long[] { 1 })]
    [InlineData("WILDCARD_MATCH(V, 'a_*')", new long[] { 3 })]
    // The search text is a column here, so it is escaped in SQL by the REPLACE chain.
    [InlineData("CONTAINS(V, NEEDLE)", new long[] { 1, 3, 5 })]
    [InlineData("ENDS_WITH(V, NEEDLE)", new long[] { 1 })]
    public async Task Text_predicates_treat_like_metacharacters_literally(string filter, long[] expected)
        => Assert.Equal(expected, await Ids(Definition("SELECT ID, V, NEEDLE FROM WORDS"), filter));

    [Theory]
    [InlineData("%", 1L)]
    [InlineData("0%", 1L)]
    [InlineData("_", 3L)]
    [InlineData("A_B", 3L)]
    [InlineData("\\", 5L)]
    public async Task Toolbar_search_treats_like_metacharacters_literally(string search, long expected)
        => Assert.Equal([expected], await Ids(Definition(), search: search));

    [Theory]
    [InlineData("0%", "100%")]
    [InlineData("_", "a_b")]
    [InlineData("K\\S", "back\\slash")]
    public async Task Lov_search_treats_like_metacharacters_literally(string search, string expected)
    {
        var result = await _executor.Lov(Definition(), new ReportLovRequest
        {
            Document = new ReportState(),
            Table = "definition",
            Column = "V",
            Search = search,
        }, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal([expected], result.Items);
        Assert.False(result.Truncated);
    }

    [Fact]
    public async Task Searches_ignore_ascii_case_in_text_that_holds_accented_letters()
    {
        // SQLite folds ASCII letters only. These searches differ from the stored text in ASCII
        // case alone, so they hold whichever side does the folding.
        Assert.Equal([7L], await Ids(Definition(), search: "CAFé"));
        Assert.Equal([8L], await Ids(Definition(), search: "COLE"));

        var values = await _executor.Lov(Definition(), new ReportLovRequest
        {
            Document = new ReportState(),
            Table = "definition",
            Column = "V",
            Search = "CAF",
        }, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["café"], values.Items);
    }

    [Fact]
    public async Task Searches_find_text_by_its_own_accented_capital()
    {
        // SQLite leaves "É" alone on both sides, so the stored capital matches itself. Lowering
        // the search text in .NET turned it into "é", which the unfolded column never equalled.
        Assert.Equal([8L], await Ids(Definition(), search: "École"));
        Assert.Equal([8L], await Ids(Definition(), search: "É"));

        var values = await _executor.Lov(Definition(), new ReportLovRequest
        {
            Document = new ReportState(),
            Table = "definition",
            Column = "V",
            Search = "École",
        }, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["École"], values.Items);
    }

    [Fact]
    public async Task Text_predicates_find_text_by_its_own_accented_capital()
    {
        Assert.Equal([8L], await Ids(Definition(), "CONTAINS(V, 'École')"));
        Assert.Equal([8L], await Ids(Definition(), "STARTS_WITH(V, 'Éc')"));
        Assert.Equal([8L], await Ids(Definition(), "LOWER(V) = LOWER('École')"));
    }
}
