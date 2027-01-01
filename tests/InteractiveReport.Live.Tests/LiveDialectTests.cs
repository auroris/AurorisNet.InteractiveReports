using System.Collections.Concurrent;
using System.Data;
using System.Data.Common;
using System.Text.Json;
using InteractiveReport.Core.Composition;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Expressions;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using Microsoft.Data.SqlClient;
using Microsoft.Data.Sqlite;
using Npgsql;
using Oracle.ManagedDataAccess.Client;
using static InteractiveReport.Core.Tests.TestFixtures;

namespace InteractiveReport.Core.Tests;

/// <summary>
/// The M5 verification pass: the same engine corpus the SQLite e2e suite locks, executed
/// against real SQL Server, Oracle, and PostgreSQL instances. Skipped unless the
/// environment provides connection strings:
///
///   IR_TEST_SQLSERVER  e.g. Server=vm;Database=irtest;User Id=irtest;Password=...;TrustServerCertificate=True
///   IR_TEST_ORACLE     e.g. User Id=irtest;Password=...;Data Source=vm:1521/XEPDB1
///   IR_TEST_POSTGRES   e.g. Host=vm;Port=5432;Database=irtest;Username=irtest;Password=...
///
/// Each run drops and recreates a table named IR_TEST_ORDERS in that database and seeds
/// the canonical 10 rows (see docs/TESTING.md). Expected numbers are identical across
/// all dialects — including blank-count 4, which converges by design: SQLite/SqlServer/
/// Postgres count 3 NULLs + 1 empty string; Oracle turns the empty string into a 4th NULL.
/// (Postgres folds unquoted identifiers to lowercase; the engine's case-insensitive
/// schema matching and response dictionaries absorb that without special-casing.)
///
/// Oracle 11g mode runs the same corpus against the modern Oracle server with the dialect
/// forced: an 11g server cannot be provisioned, but its SQL is valid on every later version,
/// and Oracle11gVocabularyGuard fails any statement that leaves 11g's vocabulary.
/// </summary>
public class LiveDialectTests
{
    public static TheoryData<ReportDialect> Dialects => new()
    {
        ReportDialect.SqlServer,
        ReportDialect.Oracle,
        ReportDialect.Oracle11g,
        ReportDialect.Postgres,
    };

    private static readonly IReadOnlyDictionary<string, object?> NoParams = new Dictionary<string, object?>();

    private static async Task<bool> SqlServerSnapshotEnabled(LiveDb live)
    {
        await using var connection = live.CreateConnection("live");
        await connection.OpenAsync();
        await using var command = connection.CreateCommand();
        command.CommandText =
            "SELECT snapshot_isolation_state FROM sys.databases WHERE database_id = DB_ID()";
        return Convert.ToInt32(await command.ExecuteScalarAsync()) == 1;
    }

    private const string OracleSnapshotSkip =
        "Oracle rejects a read-only snapshot of the freshly recreated seed table with ORA-01466, so the "
        + "instance's snapshot dating is inconsistent (seen after a clock or time-zone change on the VM); "
        + "restart the Oracle instance and listener";

    /// <summary>
    /// The seed fixture recreates the seed table when Oracle cannot snapshot-read it, so a failure here
    /// means even a fresh table is rejected: the instance's snapshot dating is broken, which has nothing
    /// to do with the engine, and the snapshot tests skip with the remedy instead.
    /// </summary>
    private static async Task<bool> OracleSnapshotReadsWork(LiveDb live)
    {
        await using var connection = live.CreateConnection("live");
        await connection.OpenAsync();
        return LiveDb.CanSnapshotRead(connection);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Schema_discovery_reports_number_and_text_kinds(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var schema = await live.Executor.GetSchema(live.Definition(), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(ColumnKind.Number, schema.Single(c => c.Name.Equals("AMOUNT", StringComparison.OrdinalIgnoreCase)).Kind);
        Assert.Equal(ColumnKind.Text, schema.Single(c => c.Name.Equals("CUSTOMER", StringComparison.OrdinalIgnoreCase)).Kind);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Pathological_column_names_round_trip(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var definition = live.Definition();
        definition.Name = $"live-identifier-torture-{dialect}";
        definition.Sql = IdentifierTortureCorpus.DefinitionSql(dialect, "IR_TEST_ORDERS");

        await IdentifierTortureCorpus.AssertRoundTrip(live.Executor, definition);
    }

    [Fact]
    public async Task Oracle_binding_parser_misreads_double_dash_inside_a_quoted_identifier()
    {
        var live = LiveDb.For(ReportDialect.Oracle);
        await using var connection = live.CreateConnection("live");
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        const string parameterizedSql =
            "SELECT COUNT(*) FROM (SELECT NOTES AS \"semi--name\" FROM IR_TEST_ORDERS) ir WHERE :probe = 1";

        await using var parameterized = Assert.IsType<OracleCommand>(connection.CreateCommand());
        parameterized.BindByName = true;
        parameterized.CommandText = parameterizedSql;
        parameterized.Parameters.Add(new OracleParameter("probe", 1));

        var exception = await Assert.ThrowsAsync<OracleException>(
            () => parameterized.ExecuteScalarAsync(TestContext.Current.CancellationToken));
        Assert.Equal(1008, exception.Number);

        await using var inlined = connection.CreateCommand();
        inlined.CommandText = parameterizedSql.Replace(":probe", "1", StringComparison.Ordinal);
        Assert.Equal(10, Convert.ToInt32(await inlined.ExecuteScalarAsync(TestContext.Current.CancellationToken)));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Filter_sort_page(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        StageLayer Source() => new()
        {
            Filters = [Filter("STATUS = 'SHIPPED'")],
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
            Highlights =
            [
                new HighlightRule
                {
                    Id = "big", Scope = "row", Expr = "AMOUNT >= 5000",
                    Style = new HighlightStyle { Bg = "#fee2e2" },
                },
            ],
        };

        var first = await live.Executor.Query(live.Definition(), Doc(
            source: Source(),
            page: new PageRequest { Index = 1, Size = 3 }), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(5, first.TotalRows);
        Assert.Equal([9000m, 7500m, 5000m], first.Rows.Select(r => Convert.ToDecimal(r["AMOUNT"])));
        Assert.Equal(3, first.Highlights.Count(hit => hit.Id == "big"));

        // A later page is where offset emulation (Oracle 11g's ROWNUM window) must still return
        // exactly the projection: the decoration marker rides along but is never exposed.
        var second = await live.Executor.Query(live.Definition(), Doc(
            source: Source(),
            page: new PageRequest { Index = 2, Size = 3 }), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(5, second.TotalRows);
        Assert.Equal([3000m, 1500m], second.Rows.Select(r => Convert.ToDecimal(r["AMOUNT"])));
        Assert.Empty(second.Highlights);
        Assert.All(second.Rows, row => Assert.Equal(5, row.Count));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Key_columns_keep_equal_sort_values_in_one_order_across_pages(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var definition = live.Definition();
        definition.KeyColumns = ["ORDER_ID"];
        var ids = new List<long>();
        for (var index = 1; index <= 5; index++)
        {
            var page = await live.Executor.Query(definition, Doc(
                source: new StageLayer { Sorts = [new SortRule { Col = "STATUS" }] },
                page: new PageRequest { Index = index, Size = 2 }), NoParams, TestContext.Current.CancellationToken);
            ids.AddRange(page.Rows.Select(row => Convert.ToInt64(row["ORDER_ID"])));
        }
        var all = await live.Executor.Query(definition, Doc(
            source: new StageLayer { Sorts = [new SortRule { Col = "STATUS" }] },
            page: new PageRequest { Index = 1, Size = 0 }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(10, ids.Distinct().Count());
        Assert.Equal(all.Rows.Select(row => Convert.ToInt64(row["ORDER_ID"])), ids);
        foreach (var status in all.Rows.GroupBy(row => row["STATUS"]))
        {
            var group = status.Select(row => Convert.ToInt64(row["ORDER_ID"])).ToList();
            Assert.Equal(group.Order(), group);
        }
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Search_is_case_insensitive(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(search: "ACME"), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(3, result.TotalRows);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Highlight_conditions_use_the_shared_expression_pipeline(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
            Highlights =
            [
                new HighlightRule
                {
                    Id = "large", Scope = "row", Expr = "ROUND(AMOUNT, 0) >= 9000",
                    Style = new HighlightStyle { Bg = "#fee2e2" },
                },
                new HighlightRule
                {
                    Id = "acme", Scope = "cell", Col = "CUSTOMER",
                    Expr = "CONTAINS(CUSTOMER, 'ACME')",
                    Style = new HighlightStyle { Bg = "#fef3c7" },
                },
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(2, result.Highlights.Count(hit => hit.Id == "large"));
        Assert.Equal(3, result.Highlights.Count(hit => hit.Id == "acme"));
        Assert.All(result.Highlights.Where(hit => hit.Id == "acme"),
            hit => Assert.Equal("CUSTOMER", hit.Col, ignoreCase: true));
        Assert.All(result.Rows, row =>
            Assert.DoesNotContain(row.Keys, key => key.StartsWith("__ir_highlight_", StringComparison.OrdinalIgnoreCase)));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Blank_counts_converge_across_dialects(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Filters = [Filter("NOTES IS NULL OR NOTES = ''")],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(4, result.TotalRows);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Between_and_in_compose(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Filters =
            [
                Filter("AMOUNT BETWEEN 1000 AND 8000"),
                Filter("IN_LIST(STATUS, 'SHIPPED', 'PENDING')"),
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5, result.TotalRows);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Aggregates_are_exact(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Filters = [Filter("STATUS = 'SHIPPED'")],
            Aggregates =
            [
                new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Avg },
                new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Median },
                new AggregateRule { Col = "CUSTOMER", Fn = AggregateFn.CountDistinct },
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        var amount = result.Aggregates["AMOUNT"];
        Assert.Equal(26000m, Convert.ToDecimal(amount["sum"]));
        Assert.Equal(5200m, Convert.ToDecimal(amount["avg"]));   // SqlServer AVG float-cast path
        Assert.Equal(5000m, Convert.ToDecimal(amount["median"]));
        Assert.Equal(4L, Convert.ToInt64(result.Aggregates["CUSTOMER"]["countDistinct"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Breaks_group_and_total(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Breaks = ["STATUS"],
            Aggregates = [new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(4, result.BreakTotals.Count);
        Assert.Equal([1L, 1L, 3L, 5L], result.BreakTotals.Select(b => b.Rows));
        Assert.Equal(
            [6000m, 400m, 14800m, 26000m],
            result.BreakTotals.Select(b => Convert.ToDecimal(b.Aggregates["AMOUNT"]["sum"])));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Computed_columns_filter_sort_and_concatenate(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn { Id = "ir1", Expr = "ROUND(AMOUNT * 2, 0)" },
                new ComputedColumn { Id = "ir2", Expr = "UPPER(CUSTOMER) || '!'" },
            ],
            Filters = [Filter("ir1 >= 10000")],
            Sorts = [new SortRule { Col = "ir1", Dir = SortDir.Desc }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5, result.TotalRows);
        Assert.Equal(24000m, Convert.ToDecimal(result.Rows[0]["ir1"]));
        Assert.Equal("STARK IND!", result.Rows[0]["ir2"]);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Case_computed_column_filters_and_aggregates(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn
                {
                    Id = "ir1",
                    Expr = "CASE WHEN AMOUNT >= 6000 THEN 'BIG' WHEN AMOUNT >= 2000 THEN 'MID' ELSE 'SMALL' END",
                },
                new ComputedColumn
                {
                    Id = "ir2",
                    Expr = "CASE WHEN NOTES IS NULL THEN 0 ELSE 1 END",
                },
            ],
            Filters = [Filter("ir1 = 'BIG'")],
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
            Aggregates = [new AggregateRule { Col = "ir2", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        // BIG = amounts ≥ 6000: Stark 12000, Acme 9000, Globex 7500, Tyrell 6000.
        Assert.Equal(4, result.TotalRows);
        Assert.All(result.Rows, r => Assert.Equal("BIG", r["ir1"]));
        // Of the BIG rows, those with a real note: insured, rush, refunded.
        // Globex's NOTES is NULL. Empty-string parity is covered separately below.
        Assert.Equal(3m, Convert.ToDecimal(result.Aggregates["ir2"]["sum"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Case_blank_condition_exercises_null_and_empty_string_rows(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var result = await live.Executor.Query(live.Definition(), Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn
                {
                    Id = "ir1",
                    Expr = "CASE WHEN NOTES IS NULL OR NOTES = '' THEN 1 ELSE 0 END",
                },
            ],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        // SQL Server preserves the seeded empty string; Oracle stores it as NULL.
        // The explicit portable blank condition must count the same four rows on both.
        Assert.Equal(4m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
    }

    [Fact]
    public async Task Boolean_column_condition_executes_on_sqlserver()
    {
        var live = LiveDb.For(ReportDialect.SqlServer);
        var def = live.Definition();
        def.Name = "live-SqlServer-bool-expression";
        def.Sql = """
            SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES,
                   CAST(CASE WHEN AMOUNT >= 5000 THEN 1 ELSE 0 END AS bit) AS LARGE_FLAG
            FROM IR_TEST_ORDERS
            """;

        var result = await live.Executor.Query(def, Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn
                {
                    Id = "ir1",
                    Expr = "CASE WHEN LARGE_FLAG THEN 1 ELSE 0 END",
                },
            ],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
    }

    [Fact]
    public async Task Boolean_column_condition_executes_on_postgres()
    {
        // Postgres has REAL booleans: the same expression that lowers to "= 1" on
        // SQL Server must emit the column bare here (boolean = integer is a type
        // error in Postgres) — the two live boolean tests pin both sides.
        var live = LiveDb.For(ReportDialect.Postgres);
        var def = live.Definition();
        def.Name = "live-Postgres-bool-expression";
        def.Sql = """
            SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES,
                   (AMOUNT >= 5000) AS LARGE_FLAG
            FROM IR_TEST_ORDERS
            """;

        var result = await live.Executor.Query(def, Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn { Id = "ir1", Expr = "CASE WHEN LARGE_FLAG THEN 1 ELSE 0 END" },
            ],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Calendar_zoned_range_includes_the_lower_midnight_and_excludes_the_upper(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"calendar-midnight-{dialect}";
        def.TimeZone = "Pacific/Auckland";
        // The SQL predicate compares the unwrapped column with a native date. An implicit
        // datetimeoffset conversion uses +00:00 on SQL Server; Oracle and Postgres use the
        // configured session zone. Store different offsets so the comparison must use instants.
        var sqlServer = dialect == ReportDialect.SqlServer;
        var localTimes = sqlServer
            ? new[] { "2026-01-10 01:59:59 +02:00", "2026-01-10 02:00:00 +02:00",
                "2026-01-10 18:59:59 -05:00", "2026-01-10 19:00:00 -05:00" }
            : new[] { "2026-01-09 12:59:59 +02:00", "2026-01-09 13:00:00 +02:00",
                "2026-01-10 05:59:59 -05:00", "2026-01-10 06:00:00 -05:00" };
        def.Sql = string.Join(" UNION ALL ", localTimes.Select((time, index) => dialect switch
        {
            ReportDialect.SqlServer => $"SELECT {index} AS ID, CAST('{time}' AS datetimeoffset) AS EVENT_DATE",
            ReportDialect.Postgres => $"SELECT {index} AS ID, TIMESTAMPTZ '{time}' AS EVENT_DATE",
            _ => $"SELECT {index} AS ID, TO_TIMESTAMP_TZ('{time}', 'YYYY-MM-DD HH24:MI:SS TZH:TZM') AS EVENT_DATE FROM DUAL",
        }));
        var state = new ReportState
        {
            ActiveTable = "events",
            Range = new() { From = "2026-01-10", To = "2026-01-11" },
            Tables = new() { ["events"] = new() { From = "definition", Composables = [
                new TableComposable { Kind = "calendar", Start = "EVENT_DATE", Title = "ID" },
            ] } },
        };
        var result = await live.Executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal([1, 2], result.Rows.Select(row => Convert.ToInt32(row[result.Columns[1].Name])));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Calendar_keeps_overlaps_and_shortened_events_at_range_edges(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"calendar-{dialect}";
        def.Sql = "SELECT ORDER_ID, ORDER_DATE, ORDER_DATE_TEXT, CUSTOMER, NOTES FROM IR_TEST_ORDERS";
        var calendar = new TableComposable { Kind = "calendar", Start = "ORDER_DATE", End = "ir1", Title = "CUSTOMER" };
        var state = new ReportState
        {
            ActiveTable = "events",
            Range = new() { From = "2026-02-16", To = "2026-02-19" },
            Tables = new() { ["events"] = new() { From = "definition", Composables = [
                calendar, new TableComposable { Kind = "compute", Computed = [
                    new ComputedColumn { Id = "ir1", Expr = "CASE WHEN ORDER_ID = 7 THEN TO_DATE('2026-02-16') ELSE TO_DATE('2020-01-01') END" },
                ] },
            ] } },
        };
        var result = await live.Executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["Umbrella", "acme llc"], result.Rows.Select(row => row["CUSTOMER"]));
        calendar.End = null;
        result = await live.Executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal("acme llc", Assert.Single(result.Rows)["CUSTOMER"]);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Date_parts_extract_from_native_and_iso_text_dates(ReportDialect dialect)
    {
        // EXTRACT is strictly typed on Oracle/Postgres: the text column exercises the
        // per-dialect conversions the emitter wraps around ISO date text.
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"live-dates-{dialect}";
        def.Sql = "SELECT ORDER_ID, AMOUNT, ORDER_DATE, ORDER_DATE_TEXT FROM IR_TEST_ORDERS";

        var result = await live.Executor.Query(def, Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn { Id = "ir1", Expr = "YEAR(ORDER_DATE)" },
                new ComputedColumn { Id = "ir2", Expr = "YEAR(ORDER_DATE_TEXT)" },
                new ComputedColumn { Id = "ir3", Expr = "MONTH(ORDER_DATE_TEXT)" },
                new ComputedColumn { Id = "ir4", Expr = "DAY(ORDER_DATE)" },
            ],
            Filters = [Filter("ir1 = 2026")],
            Sorts = [new SortRule { Col = "ORDER_ID", Dir = SortDir.Asc }],
        }), NoParams, TestContext.Current.CancellationToken);

        // 2026 rows: ids 6–10.
        Assert.Equal(5, result.TotalRows);
        Assert.All(result.Rows, r =>
            Assert.Equal(Convert.ToInt32(r["ir1"]), Convert.ToInt32(r["ir2"])));   // text agrees with native
        var first = result.Rows[0];                                              // id 6 → 2026-02-16
        Assert.Equal(6, Convert.ToInt32(first["ORDER_ID"]));
        Assert.Equal(2, Convert.ToInt32(first["ir3"]));
        Assert.Equal(16, Convert.ToInt32(first["ir4"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Date_vocabulary_agrees_across_engines(ReportDialect dialect)
    {
        // The decided date design (ARCHITECTURE §8): NOW/TO_DATE/DATE_TRUNC/TO_STRING,
        // whole-day arithmetic, plain SQL comparisons, inclusive BETWEEN. Bounds are
        // fixed dates so counts are clock-independent; only ir6 needs a sane engine
        // clock (anything past 2020).
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"live-date-vocab-{dialect}";
        def.Sql = "SELECT ORDER_ID, AMOUNT, ORDER_DATE, ORDER_DATE_TEXT FROM IR_TEST_ORDERS";

        var result = await live.Executor.Query(def, Doc(source: new StageLayer
        {
            Computed =
            [
                // Inclusive 2026 window over the native date column: ids 6–10.
                new ComputedColumn { Id = "ir1", Expr = "CASE WHEN ORDER_DATE BETWEEN TO_DATE('2026-01-01') AND TO_DATE('2026-12-31') THEN 1 ELSE 0 END" },
                // Text→date conversion agrees with the native date at day granularity.
                new ComputedColumn { Id = "ir2", Expr = "CASE WHEN TO_DATE(ORDER_DATE_TEXT) = DATE_TRUNC('DAY', ORDER_DATE) THEN 1 ELSE 0 END" },
                // Whole-day arithmetic: the shifted date passes the original.
                new ComputedColumn { Id = "ir3", Expr = "CASE WHEN TO_DATE(ORDER_DATE_TEXT) + 1 > ORDER_DATE THEN 1 ELSE 0 END" },
                // Format translation parity: YYYY-MM equals the ISO text prefix.
                new ComputedColumn { Id = "ir4", Expr = "TO_STRING(ORDER_DATE, 'YYYY-MM')" },
                // Feb 2026 via month truncation: ids 6, 7, 10.
                new ComputedColumn { Id = "ir5", Expr = "CASE WHEN DATE_TRUNC('MONTH', ORDER_DATE) = TO_DATE('2026-02-01') THEN 1 ELSE 0 END" },
                // One request-scoped UTC NOW(), exercised through BETWEEN + arithmetic.
                new ComputedColumn { Id = "ir6", Expr = "CASE WHEN NOW() BETWEEN TO_DATE('2020-01-01') AND NOW() + 1 THEN 1 ELSE 0 END" },
                // NULL keeps its Date type through producers and arithmetic: with a
                // bare NULL, Oracle typed the sum as NUMBER and Postgres either made
                // an INTERVAL of it or could not resolve date_trunc at all.
                new ComputedColumn { Id = "ir7", Expr = "CASE WHEN TO_DATE(NULL) + 1 IS NULL AND DATE_TRUNC('DAY', TO_DATE(NULL)) IS NULL THEN 1 ELSE 0 END" },
            ],
            Aggregates =
            [
                new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "ir2", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "ir3", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "ir5", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "ir6", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "ir7", Fn = AggregateFn.Sum },
            ],
            Sorts = [new SortRule { Col = "ORDER_ID", Dir = SortDir.Asc }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
        Assert.Equal(10m, Convert.ToDecimal(result.Aggregates["ir2"]["sum"]));
        Assert.Equal(10m, Convert.ToDecimal(result.Aggregates["ir3"]["sum"]));
        Assert.Equal(3m, Convert.ToDecimal(result.Aggregates["ir5"]["sum"]));
        Assert.Equal(10m, Convert.ToDecimal(result.Aggregates["ir6"]["sum"]));
        Assert.Equal(10m, Convert.ToDecimal(result.Aggregates["ir7"]["sum"]));
        Assert.All(result.Rows, r =>
            Assert.Equal(((string)r["ORDER_DATE_TEXT"]!)[..7], (string)r["ir4"]!));
    }

    [Theory]
    [InlineData(ReportDialect.Sqlite)]
    [MemberData(nameof(Dialects))]
    public async Task Week_and_quarter_follow_the_local_calendar(ReportDialect dialect)
    {
        var ct = TestContext.Current.CancellationToken;
        await using DbConnection connection = dialect == ReportDialect.Sqlite
            ? new SqliteConnection("Data Source=:memory:")
            : LiveDb.For(dialect).CreateConnection("live");
        await connection.OpenAsync(ct);
        await using var command = connection.CreateCommand();
        var oracle = dialect is ReportDialect.Oracle or ReportDialect.Oracle11g;
        if (oracle || dialect == ReportDialect.Postgres)
        {
            command.CommandText = oracle ? "ALTER SESSION SET TIME_ZONE = '+00:00'" : "SET TIME ZONE 'UTC'";
            await command.ExecuteNonQueryAsync(ct);
        }

        var schema = OrdersSchema.ToDictionary(c => c.Name, StringComparer.OrdinalIgnoreCase);
        var (ast, error) = ExprParser.Parse("DATE_TRUNC('WEEK', ORDER_DATE)", schema);
        Assert.Null(error);
        var (expression, _) = ExprEmitter.Emit(ast!, dialect, DateTime.UnixEpoch);
        var (nestedAst, nestedError) = ExprParser.Parse(
            "DATE_TRUNC('QUARTER', DATE_TRUNC('QUARTER', ORDER_DATE))", schema);
        Assert.Null(nestedError);
        var (nested, _) = ExprEmitter.Emit(nestedAst!, dialect, DateTime.UnixEpoch);
        var monday = ExprFunctionEmitter.EmitDateBucket(dialect, "[ORDER_DATE]", DateBucketUnit.Week, DayOfWeek.Monday);
        var sunday = ExprFunctionEmitter.EmitDateBucket(dialect, "[ORDER_DATE]", DateBucketUnit.Week, DayOfWeek.Sunday);
        var quarter = ExprFunctionEmitter.EmitDateBucket(dialect, "[ORDER_DATE]", DateBucketUnit.Quarter, DayOfWeek.Monday);
        string DisplayDate(string sql) => dialect switch
        {
            ReportDialect.SqlServer => $"CONVERT(varchar(10), {sql}, 23)",
            ReportDialect.Sqlite => $"date({sql})",
            _ => $"TO_CHAR({sql}, 'YYYY-MM-DD')",
        };

        foreach (var (day, mondayStart, sundayStart, quarterStart) in new[]
        {
            ("1899-03-31", "1899-03-27", "1899-03-26", "1899-01-01"),
            ("2023-12-31", "2023-12-25", "2023-12-31", "2023-10-01"),
            ("2024-01-01", "2024-01-01", "2023-12-31", "2024-01-01"),
            ("2024-03-31", "2024-03-25", "2024-03-31", "2024-01-01"),
            ("2024-04-01", "2024-04-01", "2024-03-31", "2024-04-01"),
        })
        {
            // Zoned samples straddle midnight. SQL Server keeps the supplied local date,
            // whereas Oracle and PostgreSQL use the next day's date in the UTC session.
            var previous = DateOnly.ParseExact(day, "yyyy-MM-dd").AddDays(-1);
            string[] inputs = dialect switch
            {
                ReportDialect.Sqlite => [$"'{day} 12:30:00'"],
                ReportDialect.SqlServer => [$"CAST('{day}' AS date)", $"CAST('{day}T00:30:00+14:00' AS datetimeoffset)"],
                ReportDialect.Postgres => [$"DATE '{day}'", $"TIMESTAMP '{day} 12:30:00'", $"TIMESTAMPTZ '{previous:yyyy-MM-dd} 20:30:00-04:00'"],
                _ => [$"DATE '{day}'", $"TIMESTAMP '{day} 12:30:00'", $"TO_TIMESTAMP_TZ('{previous:yyyy-MM-dd} 20:30:00 -04:00', 'YYYY-MM-DD HH24:MI:SS TZH:TZM')"],
            };
            foreach (var input in inputs)
            {
                var query = new SqlKata.Query()
                    .FromRaw($"(SELECT {input} AS [ORDER_DATE]{(oracle ? " FROM DUAL" : "")}) src")
                    .SelectRaw(string.Join(", ", new[] { expression, monday, sunday, quarter, nested }.Select(DisplayDate)));
                command.CommandText = DialectSupport.GetCompiler(dialect).Compile(query).Sql;
                await using var reader = await command.ExecuteReaderAsync(ct);
                Assert.True(await reader.ReadAsync(ct));
                Assert.Equal(mondayStart, reader.GetString(0));
                Assert.Equal(mondayStart, reader.GetString(1));
                Assert.Equal(sundayStart, reader.GetString(2));
                Assert.Equal(quarterStart, reader.GetString(3));
                Assert.Equal(quarterStart, reader.GetString(4));
            }
        }
    }

    [Theory]
    [InlineData(ReportDialect.Postgres)]
    [InlineData(ReportDialect.Oracle)]
    [InlineData(ReportDialect.Oracle11g)]
    public async Task Chart_bucket_preserves_a_stored_day_skipped_by_the_session_zone(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.TimeZone = "Pacific/Apia";
        var state = Doc(source: new StageLayer { Computed = [new() { Id = "ir1", Expr = "TO_DATE(D)" }] },
            tail: [ChartStage(c => { c.Type = "line"; c.Label = "ir1"; c.Bucket = "day"; c.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }]; })]);
        foreach (var (type, input) in new[] { ("date", "DATE '2011-12-30'"), ("ts", "TIMESTAMP '2011-12-30 12:00:00'") })
        {
            def.Name = $"live-{dialect}-{type}-apia";
            def.Sql = $"SELECT {input} AS \"D\"" + (dialect == ReportDialect.Postgres ? "" : " FROM DUAL");
            var result = await live.Executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
            var day = (IFormattable)Assert.Single(result.Rows)["ir1"]!;
            Assert.Equal("2011-12-30", day.ToString("yyyy-MM-dd", null));
        }
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Chart_buckets_return_the_displayed_civil_day_for_naive_and_zoned_inputs(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var ct = TestContext.Current.CancellationToken;
        foreach (var zoned in new[] { false, true })
        {
            var def = live.Definition();
            def.Name = $"live-{dialect}-bucket-{zoned}";
            def.TimeZone = "Pacific/Auckland";
            string Row(string day, int amount)
            {
                // 13:30 UTC on the previous date is just after midnight in Auckland.
                var previous = DateOnly.ParseExact(day, "yyyy-MM-dd").AddDays(-1).ToString("yyyy-MM-dd");
                var date = (dialect, zoned) switch
                {
                    (ReportDialect.SqlServer, true) => $"CAST('{day}T00:30:00+13:00' AS datetimeoffset)",
                    (ReportDialect.SqlServer, false) => $"CAST('{day}T00:30:00' AS datetime2)",
                    (ReportDialect.Postgres, true) => $"TIMESTAMPTZ '{previous} 13:30:00+00'",
                    (_, false) => $"TIMESTAMP '{day} 00:30:00'",
                    _ => $"TO_TIMESTAMP_TZ('{previous} 13:30:00 +00:00', 'YYYY-MM-DD HH24:MI:SS TZH:TZM')",
                };
                var dual = dialect is ReportDialect.Oracle or ReportDialect.Oracle11g ? " FROM DUAL" : "";
                return $"SELECT {date} AS \"D\", {amount} AS \"N\"{dual}";
            }
            def.Sql = string.Join(" UNION ALL ", Row("2024-04-01", 31), Row("2023-12-31", 2), Row("2024-03-31", 21),
                Row("2024-01-01", 4), Row("2024-01-01", 8), Row("2024-01-01", 60), Row("2024-04-01", 33));
            foreach (var (unit, weekStart, days, values) in new (string, string?, string[], decimal[])[]
            {
                ("day", null, ["2023-12-31", "2024-01-01", "2024-03-31", "2024-04-01"], [2, 8, 21, 32]),
                ("week", null, ["2023-12-25", "2024-01-01", "2024-03-25", "2024-04-01"], [2, 8, 21, 32]),
                ("week", "sunday", ["2023-12-31", "2024-03-31"], [6, 31]),
                ("month", null, ["2023-12-01", "2024-01-01", "2024-03-01", "2024-04-01"], [2, 8, 21, 32]),
                ("quarter", null, ["2023-10-01", "2024-01-01", "2024-04-01"], [2, 14.5m, 32]),
                ("year", null, ["2023-01-01", "2024-01-01"], [2, 26]),
            })
            {
                var state = Doc(tail: [ChartStage(c =>
                {
                    c.Type = "bar"; c.Label = "D"; c.Values = [new() { Id = "ir91", Col = "N", Fn = AggregateFn.Median }];
                    c.Bucket = unit; c.WeekStart = weekStart;
                })]);
                var result = await live.Executor.Query(def, state, NoParams, ct);
                Assert.Equal("date", result.Columns[0].Type);
                Assert.Equal(days, result.Rows.Select(r => ((IFormattable)r["D"]!).ToString("yyyy-MM-dd", null)));
                Assert.Equal(values, result.Rows.Select(r => Convert.ToDecimal(r["ir91"])));
                if (unit == "day" && dialect is ReportDialect.Oracle or ReportDialect.Oracle11g)
                {
                    // Oracle promotes the CASE and COALESCE result when either candidate is zoned.
                    state.Tables!["source"].Composables = [new() { Kind = "compute", Computed = [
                        new() { Id = "ir1", Expr = "D" },
                        new() { Id = "ir2", Expr = "CASE WHEN N > 0 THEN TO_DATE(ir1) ELSE TO_DATE('2000-02-01') END" },
                        new() { Id = "ir3", Expr = "COALESCE(ir2, TO_DATE('2000-02-01'))" },
                    ] }];
                    state.Tables[state.ActiveTable!].Composables![0].Label = "ir3";
                    var aliased = await live.Executor.Query(def, state, NoParams, ct);
                    Assert.Equal(days, aliased.Rows.Select(r => ((IFormattable)r["ir3"]!).ToString("yyyy-MM-dd", null)));
                    Assert.Equal(values, aliased.Rows.Select(r => Convert.ToDecimal(r["ir91"])));
                }
            }
        }
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Definition_timezone_pins_the_session_where_one_exists(ReportDialect dialect)
    {
        // def.TimeZone pins developer SQL sessions on engines that expose session
        // timezones (Oracle ALTER SESSION, Postgres SET TIME ZONE). Portable NOW()
        // remains request-scoped UTC. SQL Server deliberately ignores the setting.
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"live-tz-{dialect}";
        def.TimeZone = "Pacific/Auckland";
        def.Sql = dialect switch
        {
            ReportDialect.Oracle or ReportDialect.Oracle11g => "SELECT SESSIONTIMEZONE AS TZ FROM DUAL",
            ReportDialect.Postgres => "SELECT current_setting('TimeZone') AS \"TZ\"",
            _ => "SELECT ORDER_ID FROM IR_TEST_ORDERS",
        };

        var result = await live.Executor.Query(def, new ReportState(), NoParams, TestContext.Current.CancellationToken);

        if (dialect == ReportDialect.SqlServer)
            Assert.Equal(10, result.TotalRows);
        else
            Assert.Equal("Pacific/Auckland", (string)result.Rows.Single()["TZ"]!);
    }

    [Theory]
    [InlineData(ReportDialect.Oracle)]
    [InlineData(ReportDialect.Oracle11g)]
    public async Task Oracle_snapshot_reads_return_all_grid_datasets_from_one_read_only_scope(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        Assert.SkipUnless(await OracleSnapshotReadsWork(live), OracleSnapshotSkip);
        var def = live.Definition();
        def.Consistency = ReportConsistency.Snapshot;

        var result = await live.Executor.Query(def, Doc(source: new StageLayer
        {
            Columns = ["ORDER_ID", "CUSTOMER", "AMOUNT"],
            Sorts = [new SortRule { Col = "ORDER_ID" }],
            Breaks = ["CUSTOMER"],
            Aggregates = [new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(10, result.TotalRows);
        Assert.Equal(47_200m, Convert.ToDecimal(result.Aggregates!["AMOUNT"]["sum"]));
        Assert.NotEmpty(result.BreakTotals!);
        Assert.Equal(10, result.Rows.Count);
    }

    [Fact]
    public async Task Sql_server_disabled_snapshot_fails_with_admin_guidance()
    {
        var live = LiveDb.For(ReportDialect.SqlServer);
        Assert.SkipWhen(await SqlServerSnapshotEnabled(live),
            "SQL Server snapshot isolation is enabled; the concurrency test covers this configuration");

        var definition = live.Definition();
        definition.Consistency = ReportConsistency.Snapshot;
        var error = await Assert.ThrowsAsync<InvalidOperationException>(
            () => live.Executor.Query(definition, Doc(), NoParams, TestContext.Current.CancellationToken));

        Assert.Contains("ALLOW_SNAPSHOT_ISOLATION", error.Message);
        Assert.Contains("consistency 'none'", error.Message);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Snapshot_scope_keeps_one_view_while_a_writer_commits(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"live-snapshot-{dialect}";
        def.Consistency = ReportConsistency.Snapshot;
        def.CommandTimeoutSeconds = 5;

        if (dialect == ReportDialect.SqlServer)
        {
            Assert.SkipUnless(await SqlServerSnapshotEnabled(live),
                "enable SQL Server snapshot reads with ALTER DATABASE [database] SET ALLOW_SNAPSHOT_ISOLATION ON");
        }
        if (dialect is ReportDialect.Oracle or ReportDialect.Oracle11g)
            Assert.SkipUnless(await OracleSnapshotReadsWork(live), OracleSnapshotSkip);

        try
        {
            var manager = new ReportConnectionManager(live);
            var snapshot = await OpenSnapshot(manager, live, def, dialect);
            await using var reportConnection = snapshot.Connection;
            await using var scope = snapshot.Scope;
            var before = snapshot.Amount;

            // A read-consistency strategy must not make this writer wait for the
            // report to finish. The short command timeout turns accidental read locks
            // into a deterministic failure rather than a slow test.
            await using (var writer = await Open(live))
            await using (var update = writer.CreateCommand())
            {
                update.CommandText = "UPDATE IR_TEST_ORDERS SET AMOUNT = AMOUNT + 1 WHERE ORDER_ID = 1";
                update.CommandTimeout = 5;
                Assert.Equal(1, await update.ExecuteNonQueryAsync(TestContext.Current.CancellationToken));
            }

            var during = await Amount(reportConnection, scope.Transaction);
            Assert.Equal(before, during);
            await scope.CompleteAsync(CancellationToken.None);

            await using var observer = await Open(live);
            Assert.Equal(before + 1, await Amount(observer, transaction: null));
        }
        finally
        {
            await using var cleanup = await Open(live);
            await using var restore = cleanup.CreateCommand();
            restore.CommandText = "UPDATE IR_TEST_ORDERS SET AMOUNT = 9000 WHERE ORDER_ID = 1";
            restore.CommandTimeout = 5;
            await restore.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
        }

        static async Task<DbConnection> Open(LiveDb database)
        {
            var connection = database.CreateConnection("live");
            await connection.OpenAsync();
            return connection;
        }

        static async Task<(DbConnection Connection, ReportReadScope Scope, decimal Amount)> OpenSnapshot(
            ReportConnectionManager manager,
            LiveDb database,
            ReportDefinition definition,
            ReportDialect dialect)
        {
            for (var attempt = 0; ; attempt++)
            {
                var connection = await Open(database);
                ReportReadScope? scope = null;
                try
                {
                    scope = await manager.BeginReadScope(connection, definition, CancellationToken.None);
                    return (connection, scope, await Amount(connection, scope.Transaction));
                }
                catch (OracleException ex) when (
                    dialect is ReportDialect.Oracle or ReportDialect.Oracle11g
                    && ex.Number == 1466
                    && attempt < 11)
                {
                    // On a fresh schema the fixture has just created this table. Oracle's
                    // documented recovery for a snapshot crossing that DDL is to roll
                    // back and re-execute; production report schemas are stable.
                    if (scope is not null) await scope.DisposeAsync();
                    await connection.DisposeAsync();
                    await Task.Delay(250);
                }
                catch
                {
                    if (scope is not null) await scope.DisposeAsync();
                    await connection.DisposeAsync();
                    throw;
                }
            }
        }

        static async Task<decimal> Amount(DbConnection connection, DbTransaction? transaction)
        {
            await using var command = connection.CreateCommand();
            command.CommandText = "SELECT AMOUNT FROM IR_TEST_ORDERS WHERE ORDER_ID = 1";
            command.CommandTimeout = 5;
            command.Transaction = transaction;
            return Convert.ToDecimal(await command.ExecuteScalarAsync());
        }
    }

    [Fact]
    public async Task Postgres_runs_reader_parameters_inside_array_expressions()
    {
        var live = LiveDb.For(ReportDialect.Postgres);
        var definition = live.Definition();
        definition.Sql = "SELECT (ARRAY['first', @p0])[@slot::integer] AS item WHERE (ARRAY[{{RowRestriction}}])[1]";
        definition.Parameters = new()
        {
            ["p0"] = new() { Type = ReportParameterType.Text, Label = "Item" },
            ["slot"] = new() { Type = ReportParameterType.Number, Label = "Position" },
        };
        var state = Doc();
        state.Parameters = new()
        {
            ["p0"] = JsonSerializer.SerializeToElement("second"),
            ["slot"] = JsonSerializer.SerializeToElement(2),
        };
        var restricted = ReportSqlTemplate.Bind(definition, "(ARRAY[?::boolean])[?::integer]", [true, 1], NoParams);
        var result = await live.Executor.Query(restricted.Definition, state, restricted.Parameters, TestContext.Current.CancellationToken);
        Assert.Equal("second", Assert.Single(result.Rows)["item"]);
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Report_period_compares_utc_instants_with_a_stored_timestamp(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var definition = live.Definition();
        definition.Name = $"live-report-period-{dialect}";
        definition.TimeZone = "America/Edmonton";
        // An expanded 30-character name and a SQL keyword are both valid reader bindings.
        const string period = "reportingPeriodForMonthlyOrder";
        definition.Parameters = new()
        {
            [period] = new() { Type = ReportParameterType.Period, Label = "Period", Required = true },
            ["select"] = new() { Type = ReportParameterType.Number, Label = "First order" },
        };
        var marker = dialect is ReportDialect.Oracle or ReportDialect.Oracle11g ? ":" : "@";
        definition.Sql = $"SELECT ORDER_ID FROM IR_TEST_ORDERS WHERE ORDER_INSTANT >= {marker}{period}Start "
            + $"AND ORDER_INSTANT < {marker}{period}End AND ORDER_ID >= {marker}select /* {marker}asOf */";
        var state = Doc();
        state.Parameters = new()
        {
            [period] = JsonSerializer.SerializeToElement(new { from = "2026-02-08", to = "2026-02-28" }),
            ["select"] = JsonSerializer.SerializeToElement(5),
        };
        state.AsOf = "2026-02-19T12:00:00Z";

        var result = await live.Executor.Query(definition, state, NoParams, TestContext.Current.CancellationToken);

        // The February 19 order is at the cutoff itself. The exclusive end excludes it.
        Assert.Equal([6, 7], result.Rows.Select(row => Convert.ToInt32(row["ORDER_ID"])).Order());
    }

    [Fact]
    public async Task SqlServer_period_dates_and_midnight_timestamps_keep_their_declared_types()
    {
        var live = LiveDb.For(ReportDialect.SqlServer);
        var definition = live.Definition();
        definition.Name = "live-sql-date-projection";
        definition.Parameters = new() { ["period"] = new() { Type = ReportParameterType.Period, Label = "Period" } };
        definition.Sql = "SELECT @periodFrom AS PERIOD_DATE, CAST(@periodFrom AS datetime2) AS MIDNIGHT";
        var state = Doc();
        state.Parameters = new() { ["period"] = JsonSerializer.SerializeToElement(new { from = "2026-10-01", to = "2026-10-31" }) };

        var result = await live.Executor.Query(definition, state, NoParams, TestContext.Current.CancellationToken);
        var row = JsonSerializer.SerializeToElement(Assert.Single(result.Rows));
        Assert.Equal("2026-10-01", row.GetProperty("PERIOD_DATE").GetString());
        Assert.Equal("2026-10-01T00:00:00", row.GetProperty("MIDNIGHT").GetString());
        var table = InteractiveReport.Client.FileDownload.CsvReportPresentation.Render(result);
        var csv = InteractiveReport.Client.FileDownload.CsvWriter.Write(table.Columns, table.Rows);
        Assert.Contains("2026-10-01,2026-10-01 00:00:00", System.Text.Encoding.UTF8.GetString(csv));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Report_period_and_cutoff_select_as_whole_unix_seconds(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var definition = live.Definition();
        definition.Name = $"live-report-seconds-{dialect}";
        definition.TimeZone = "America/Edmonton";
        definition.Parameters = new() { ["period"] = new() { Type = ReportParameterType.Period, Label = "Period" } };
        var m = dialect is ReportDialect.Oracle or ReportDialect.Oracle11g ? ":" : "@";
        definition.Sql = $"SELECT {m}periodStartSeconds AS START_SECONDS, {m}periodEndSeconds AS END_SECONDS, "
            + $"{m}asOfSeconds AS AS_OF_SECONDS, ({m}periodEndSeconds - {m}periodStartSeconds) / 3600 AS HOURS "
            + "FROM IR_TEST_ORDERS WHERE ORDER_ID = 1";
        var state = Doc();
        state.Parameters = new() { ["period"] = JsonSerializer.SerializeToElement(new { from = "2024-11-03", to = "2024-11-03" }) };
        state.AsOf = "2024-11-05T00:00:00Z";

        var result = await live.Executor.Query(definition, state, NoParams, TestContext.Current.CancellationToken);

        var row = Assert.Single(result.Rows);
        Assert.Equal(1730613600L, Convert.ToInt64(row["START_SECONDS"]));
        Assert.Equal(1730703600L, Convert.ToInt64(row["END_SECONDS"]));
        Assert.Equal(1730764800L, Convert.ToInt64(row["AS_OF_SECONDS"]));
        Assert.Equal(25L, Convert.ToInt64(row["HOURS"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Context_params_bind_by_name(ReportDialect dialect)
    {
        // Context param appears FIRST in the SQL but is added LAST by CommandBuilder —
        // this is the BindByName regression trap on Oracle.
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"live-ctx-{dialect}";
        var marker = dialect is ReportDialect.Oracle or ReportDialect.Oracle11g ? ":minAmount" : "@minAmount";
        def.Sql = $"SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES FROM IR_TEST_ORDERS WHERE AMOUNT >= {marker}";

        var result = await live.Executor.Query(def, Doc(source: new StageLayer
        {
            Filters = [Filter("STATUS = 'SHIPPED'")],
        }), new Dictionary<string, object?> { ["minAmount"] = 5000m }, TestContext.Current.CancellationToken);

        Assert.Equal(3, result.TotalRows);   // SHIPPED with AMOUNT >= 5000: 9000, 7500, 5000
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Group_By_and_Pivot_stages(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);

        var grouped = await live.Executor.Query(live.Definition(), Doc(tail:
        [
            Group(by: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)]),
        ]), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal([1L, 1L, 3L, 5L], grouped.Rows.Select(r => Convert.ToInt64(r["__count"])));
        Assert.Equal([6000m, 400m, 14800m, 26000m], grouped.Rows.Select(r => Convert.ToDecimal(r["ir1"])));

        var groupedTable = await live.Executor.Query(live.Definition(), Doc(tail:
        [
            Group(
                by: ["STATUS", "CUSTOMER"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                layer: new StageLayer
                {
                    Filters = [Filter("ir1 >= 1000")],
                    Breaks = ["STATUS"],
                    Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
                }),
        ]), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(7, groupedTable.TotalRows);
        Assert.Equal(46000m, Convert.ToDecimal(groupedTable.Aggregates["ir1"]["sum"]));
        var shippedGroups = groupedTable.BreakTotals.Single(total => Equals(total.Key["STATUS"], "SHIPPED"));
        Assert.Equal(4, shippedGroups.Rows);
        Assert.Equal(26000m, Convert.ToDecimal(shippedGroups.Aggregates["ir1"]["sum"]));

        var pivot = await live.Executor.Query(live.Definition(), Doc(tail:
        [
            Pivot(rows: ["CUSTOMER"], cols: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)], totals: true),
        ]), NoParams, TestContext.Current.CancellationToken);
        var shippedCell = PivotCellId("pivot1", "ir1", "SHIPPED");
        var acme = pivot.Rows.Single(r => (string?)r["CUSTOMER"] == "Acme Corp");
        Assert.Equal(12000m, Convert.ToDecimal(acme[shippedCell]));
        Assert.Equal(26000m, Convert.ToDecimal(pivot.Aggregates[shippedCell]["sum"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Raw_and_grouped_points_and_single_row_KPI_execute_on_the_provider(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        var ct = TestContext.Current.CancellationToken;
        var table = ChartStage(s =>
        {
            s.Type = "scatter";
            s.Series = "status";
            s.Values = [new() { Id = "ir7", Col = "ORDER_ID" }, new() { Id = "ir4", Col = "AMOUNT" }];
        });
        var state = Doc(tail: [table]);
        var raw = await live.Executor.Query(def, state, NoParams, ct);
        Assert.Equal(["STATUS", "ir7", "ir4"], raw.Columns.Select(c => c.Name), StringComparer.OrdinalIgnoreCase);
        Assert.Equal(10, raw.TotalRows);
        Assert.Equal(10, raw.Rows.Select(row => row["ir7"]).Distinct().Count());

        var shape = table.Composables![0];
        shape.Type = "bubble";
        shape.Label = "customer";
        shape.Values = [new() { Id = "ir7", Col = "ORDER_ID", Fn = AggregateFn.Median },
            new() { Id = "ir4", Col = "AMOUNT", Fn = AggregateFn.Median }, new() { Id = "ir9", Fn = AggregateFn.Count }];
        var grouped = await live.Executor.Query(def, state, NoParams, ct);
        Assert.Equal(["CUSTOMER", "STATUS", "ir7", "ir4", "ir9"], grouped.Columns.Select(c => c.Name), StringComparer.OrdinalIgnoreCase);
        var acme = grouped.Rows.Single(row => Equals(row[grouped.Columns[0].Name], "Acme Corp"));
        Assert.Equal(6000m, Convert.ToDecimal(acme["ir4"]));
        Assert.Equal(2, Convert.ToInt32(acme["ir9"]));

        shape.Type = "kpi";
        shape.Label = null;
        shape.Series = null;
        var kpi = await live.Executor.Query(def, state, NoParams, ct);
        Assert.Equal(["ir7", "ir4", "ir9"], kpi.Columns.Select(c => c.Name));
        var row = Assert.Single(kpi.Rows);
        Assert.Equal(5.5m, Convert.ToDecimal(row["ir7"]));
        Assert.Equal(4000m, Convert.ToDecimal(row["ir4"]));
        Assert.Equal(10, Convert.ToInt32(row["ir9"]));
        var empty = await live.Executor.Query(def, Doc(source: new StageLayer { Filters = [Filter("ORDER_ID < 0")] }, tail: [table]), NoParams, ct);
        Assert.Equal(1, empty.TotalRows);
        row = Assert.Single(empty.Rows);
        Assert.Null(row["ir7"]);
        Assert.Null(row["ir4"]);
        Assert.Equal(0, Convert.ToInt32(row["ir9"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Multiple_chart_metrics_and_series_use_exact_odd_and_even_medians(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        var chart = ChartStage(shape =>
        {
            shape.Type = "area";
            shape.Label = "STATUS";
            shape.Values = [new() { Id = "ir1", Col = "AMOUNT", Fn = AggregateFn.Median },
                new() { Id = "ir2", Fn = AggregateFn.Count }, new() { Id = "ir3", Col = "ORDER_ID", Fn = AggregateFn.Median }];
        });
        var state = Doc(tail: [chart]);
        var ct = TestContext.Current.CancellationToken;
        var result = await live.Executor.Query(def, state, NoParams, ct);
        Assert.Equal(["STATUS", "ir1", "ir2", "ir3"], result.Columns.Select(c => c.Name), StringComparer.OrdinalIgnoreCase);
        var shipped = result.Rows.Single(r => Equals(r[result.Columns[0].Name], "SHIPPED"));
        Assert.Equal((5000m, 5L, 3m), (Convert.ToDecimal(shipped["ir1"]), Convert.ToInt64(shipped["ir2"]), Convert.ToDecimal(shipped["ir3"])));

        var shape = chart.Composables![0];
        shape.Series = "customer";
        shape.Values!.RemoveRange(1, 2);
        chart.Composables.Add(new() { Kind = "sort", Sorts = [new() { Col = "ir1", Dir = SortDir.Desc }] });
        result = await live.Executor.Query(def, state, NoParams, ct);
        Assert.Equal(["STATUS", "CUSTOMER", "ir1"], result.Columns.Select(c => c.Name), StringComparer.OrdinalIgnoreCase);
        var acme = result.Rows.Single(r => Equals(r[result.Columns[1].Name], "Acme Corp"));
        Assert.Equal(6000m, Convert.ToDecimal(acme["ir1"]));
        Assert.Equal(12000m, Convert.ToDecimal(result.Rows[0]["ir1"]));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Chart_view_orders_by_metric_and_caps_points(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);

        // Value-desc ordering exercises ORDER BY on the aggregate alias inside a
        // grouped query — the one construct charts emit that no other view does.
        var chart = await live.Executor.Query(live.Definition(), Doc(tail:
        [
            ChartStage(shape =>
            {
                shape.Type = "bar";
                shape.Label = "STATUS";
                shape.Values = [new() { Id = "ir91", Col = "AMOUNT", Fn = AggregateFn.Sum }];
                shape.Sort = new ChartSortSpec { By = "value", Dir = SortDir.Desc };
            }),
        ]), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(
            ["SHIPPED", "PENDING", "CANCELLED", "NEW"],
            chart.Rows.Select(r => (string)r[chart.Columns[0].Name]!));
        Assert.Equal(
            [26000m, 14800m, 6000m, 400m],
            chart.Rows.Select(r => Convert.ToDecimal(r["ir91"])));

        // Overflow is a precise error, never truncation: 9 distinct customers > 3.
        var def = live.Definition();
        def.Name = $"live-chart-cap-{dialect}";
        def.MaxChartPoints = 3;
        var ex = await Assert.ThrowsAsync<ReportValidationException>(() =>
            live.Executor.Query(def, Doc(tail:
            [
                ChartStage(shape =>
                {
                    shape.Type = "pie";
                    shape.Label = "CUSTOMER";
                    shape.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
                }),
            ]), NoParams, TestContext.Current.CancellationToken));
        Assert.Contains(ex.Errors, e => e.Path == "tables.chart1.composables[0]" && e.Message.Contains("3 points"));
    }

    [Theory]
    [MemberData(nameof(Dialects))]
    public async Task Export_truncates_at_max_rows(ReportDialect dialect)
    {
        var live = LiveDb.For(dialect);
        var def = live.Definition();
        def.Name = $"live-export-{dialect}";
        def.MaxRows = 3;

        var export = await live.Executor.Download(def, Doc(source: new StageLayer
        {
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
        }), NoParams, ct: TestContext.Current.CancellationToken);

        Assert.True(export.Truncated);
        Assert.Equal(3, export.Rows.Count);
    }
}

/// <summary>
/// One lazily-seeded database per dialect per test run. Skips (never fails) when the
/// environment variable is absent.
/// </summary>
internal sealed class LiveDb : IReportConnectionFactory
{
    private static readonly ConcurrentDictionary<ReportDialect, Lazy<LiveDb>> Instances = new();

    private readonly ReportDialect _dialect;
    private readonly string _connectionString;
    public ReportExecutor Executor { get; }

    public static LiveDb For(ReportDialect dialect)
    {
        var env = dialect switch
        {
            ReportDialect.SqlServer => "IR_TEST_SQLSERVER",
            ReportDialect.Oracle or ReportDialect.Oracle11g => "IR_TEST_ORACLE",
            ReportDialect.Postgres => "IR_TEST_POSTGRES",
            _ => throw new ArgumentOutOfRangeException(nameof(dialect), dialect, null),
        };
        var cs = Environment.GetEnvironmentVariable(env);
        Assert.SkipWhen(string.IsNullOrWhiteSpace(cs), $"set {env} to run live {dialect} verification");

        // Oracle 11g mode shares the Oracle seed: same server, same table, only the dialect
        // the engine compiles for differs. The Oracle instance seeds; this one never does.
        if (dialect == ReportDialect.Oracle11g) For(ReportDialect.Oracle);
        return Instances.GetOrAdd(dialect, d => new Lazy<LiveDb>(() => new LiveDb(d, cs!))).Value;
    }

    private LiveDb(ReportDialect dialect, string connectionString)
    {
        _dialect = dialect;
        _connectionString = connectionString;
        // The modern server accepts 12c syntax silently; in 11g mode the guard rejects it
        // the way an 11g server would.
        Executor = new ReportExecutor(
            this,
            new SchemaCache(),
            dialect == ReportDialect.Oracle11g ? new Oracle11gVocabularyGuard<ReportExecutor>() : null);
        if (dialect != ReportDialect.Oracle11g) Seed();
    }

    public DbConnection CreateConnection(string name) => _dialect switch
    {
        ReportDialect.SqlServer => new SqlConnection(_connectionString),
        ReportDialect.Oracle or ReportDialect.Oracle11g => new OracleConnection(_connectionString),
        ReportDialect.Postgres => new NpgsqlConnection(_connectionString),
        _ => throw new ArgumentOutOfRangeException(nameof(_dialect), _dialect, null),
    };

    public ReportDefinition Definition() => new()
    {
        Name = $"live-{_dialect}",
        Connection = "live",
        Dialect = _dialect,
        Sql = "SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES FROM IR_TEST_ORDERS",
    };

    /// <summary>
    /// Creates the seed table only when it is missing, has the wrong shape, or (Oracle) can no longer
    /// be read in a read-only snapshot, then reseeds its rows with plain DML. Recreating it on every
    /// run would put a DDL boundary a few seconds before the first tests, and Oracle rejects a
    /// read-only snapshot that crosses one with ORA-01466, so the table is the one object the battery
    /// keeps between runs. A table created while the instance's clock was skewed stays unreadable in
    /// snapshot mode after the clock is corrected, which is the case the snapshot probe catches.
    /// </summary>
    private void Seed()
    {
        using var conn = CreateConnection("live");
        conn.Open();

        var usable = HasExpectedShape(conn)
            && (_dialect != ReportDialect.Oracle || CanSnapshotRead(conn));
        if (!usable)
        {
            Execute(conn, _dialect switch
            {
                ReportDialect.SqlServer => "IF OBJECT_ID('IR_TEST_ORDERS', 'U') IS NOT NULL DROP TABLE IR_TEST_ORDERS",
                ReportDialect.Postgres => "DROP TABLE IF EXISTS IR_TEST_ORDERS",
                _ => """
                     BEGIN
                         EXECUTE IMMEDIATE 'DROP TABLE IR_TEST_ORDERS';
                     EXCEPTION WHEN OTHERS THEN
                         IF SQLCODE != -942 THEN RAISE; END IF;
                     END;
                     """,
            });
            CreateSeedTable(conn);
            // A fresh Oracle table still sits inside that consistency window; let it pass once.
            if (_dialect == ReportDialect.Oracle) Thread.Sleep(TimeSpan.FromSeconds(5));
        }

        Execute(conn, "DELETE FROM IR_TEST_ORDERS");
        InsertSeedRows(conn);
    }

    /// <summary>Whether a read-only transaction on this connection can read the seed table (Oracle ORA-01466 otherwise).</summary>
    internal static bool CanSnapshotRead(DbConnection conn)
    {
        using var transaction = conn.BeginTransaction(IsolationLevel.ReadCommitted);
        try
        {
            using (var control = conn.CreateCommand())
            {
                control.Transaction = transaction;
                control.CommandText = "SET TRANSACTION READ ONLY";
                control.ExecuteNonQuery();
            }
            using var read = conn.CreateCommand();
            read.Transaction = transaction;
            read.CommandText = "SELECT COUNT(*) FROM IR_TEST_ORDERS";
            read.ExecuteScalar();
            return true;
        }
        catch (OracleException ex) when (ex.Number == 1466)
        {
            return false;
        }
        finally
        {
            transaction.Rollback();
        }
    }

    private static bool HasExpectedShape(DbConnection conn)
    {
        try
        {
            using var probe = conn.CreateCommand();
            probe.CommandText =
                "SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES, ORDER_DATE, ORDER_DATE_TEXT, ORDER_INSTANT "
                + "FROM IR_TEST_ORDERS WHERE 1 = 0";
            probe.ExecuteScalar();
            return true;
        }
        catch (DbException)
        {
            return false;
        }
    }

    private void CreateSeedTable(DbConnection conn)
    {
        Execute(conn, _dialect switch
        {
            ReportDialect.SqlServer => """
                CREATE TABLE IR_TEST_ORDERS (
                    ORDER_ID INT PRIMARY KEY,
                    CUSTOMER NVARCHAR(100) NOT NULL,
                    STATUS   NVARCHAR(20) NOT NULL,
                    AMOUNT   DECIMAL(12,2) NOT NULL,
                    NOTES    NVARCHAR(200) NULL,
                    ORDER_DATE DATE NOT NULL,
                    ORDER_DATE_TEXT NVARCHAR(10) NOT NULL,
                    ORDER_INSTANT DATETIMEOFFSET NOT NULL
                )
                """,
            // Unquoted on purpose: names fold to lowercase, matching the unquoted
            // identifiers in the definition's base SELECT.
            ReportDialect.Postgres => """
                CREATE TABLE IR_TEST_ORDERS (
                    ORDER_ID INT PRIMARY KEY,
                    CUSTOMER VARCHAR(100) NOT NULL,
                    STATUS   VARCHAR(20) NOT NULL,
                    AMOUNT   NUMERIC(12,2) NOT NULL,
                    NOTES    VARCHAR(200) NULL,
                    ORDER_DATE DATE NOT NULL,
                    ORDER_DATE_TEXT VARCHAR(10) NOT NULL,
                    ORDER_INSTANT TIMESTAMP WITH TIME ZONE NOT NULL
                )
                """,
            _ => """
                CREATE TABLE IR_TEST_ORDERS (
                    ORDER_ID NUMBER(10) PRIMARY KEY,
                    CUSTOMER VARCHAR2(100) NOT NULL,
                    STATUS   VARCHAR2(20) NOT NULL,
                    AMOUNT   NUMBER(12,2) NOT NULL,
                    NOTES    VARCHAR2(200) NULL,
                    ORDER_DATE DATE NOT NULL,
                    ORDER_DATE_TEXT VARCHAR2(10) NOT NULL,
                    ORDER_INSTANT TIMESTAMP WITH TIME ZONE NOT NULL
                )
                """,
        });
    }

    private void InsertSeedRows(DbConnection conn)
    {
        // The canonical 10 rows — must match SqliteE2EFixture. On Oracle the ''
        // note becomes NULL at insert, which is exactly the semantic the blank
        // operator's dialect handling accounts for. ORDER_DATE_TEXT is the same
        // date as ISO text, for the date-part-on-text expression coverage.
        var rows = new (int Id, string Customer, string Status, decimal Amount, string? Notes, string Date)[]
        {
            (1, "Acme Corp", "SHIPPED", 9000m, "rush", "2025-11-03"),
            (2, "Globex", "SHIPPED", 7500m, null, "2025-07-21"),
            (3, "Initech", "SHIPPED", 5000m, "", "2025-03-09"),
            (4, "Acme Corp", "SHIPPED", 3000m, "fragile", "2025-12-30"),
            (5, "Hooli", "SHIPPED", 1500m, null, "2025-05-14"),
            (6, "acme llc", "PENDING", 2000m, "call first", "2026-02-16"),
            (7, "Umbrella", "PENDING", 800m, null, "2026-02-08"),
            (8, "Stark Ind", "PENDING", 12000m, "insured", "2026-06-27"),
            (9, "Wayne Ent", "NEW", 400m, "standard", "2026-04-01"),
            (10, "Tyrell Corp", "CANCELLED", 6000m, "refunded", "2026-02-19"),
        };

        var prefix = _dialect == ReportDialect.SqlServer ? "@" : ":";
        foreach (var r in rows)
        {
            using var cmd = conn.CreateCommand();
            cmd.CommandText =
                $"INSERT INTO IR_TEST_ORDERS (ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES, ORDER_DATE, ORDER_DATE_TEXT, ORDER_INSTANT) " +
                $"VALUES ({prefix}id, {prefix}customer, {prefix}status, {prefix}amount, {prefix}notes, {prefix}orderDate, {prefix}orderDateText, {prefix}orderInstant)";
            AddParam(cmd, "id", r.Id);
            AddParam(cmd, "customer", r.Customer);
            AddParam(cmd, "status", r.Status);
            AddParam(cmd, "amount", r.Amount);
            AddParam(cmd, "notes", (object?)r.Notes ?? DBNull.Value);
            var orderDate = DateTime.ParseExact(r.Date, "yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
            AddParam(cmd, "orderDate", orderDate);
            var noonUtc = new DateTimeOffset(orderDate.AddHours(12), TimeSpan.Zero);
            if (cmd is OracleCommand oracle)
                oracle.Parameters.Add("orderInstant", OracleDbType.TimeStampTZ).Value =
                    new Oracle.ManagedDataAccess.Types.OracleTimeStampTZ(noonUtc.UtcDateTime, "+00:00");
            else
                AddParam(cmd, "orderInstant", noonUtc);
            AddParam(cmd, "orderDateText", r.Date);
            cmd.ExecuteNonQuery();
        }
    }

    private static void Execute(DbConnection conn, string sql)
    {
        using var cmd = conn.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }

    private static void AddParam(DbCommand cmd, string name, object value)
    {
        if (cmd is OracleCommand oracle) oracle.BindByName = true;
        var p = cmd.CreateParameter();
        p.ParameterName = name;
        p.Value = value;
        cmd.Parameters.Add(p);
    }
}
