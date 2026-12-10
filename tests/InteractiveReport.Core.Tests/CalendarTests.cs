using InteractiveReport.Core.Composition;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using InteractiveReport.Core.Validation;

namespace InteractiveReport.Core.Tests;

public sealed class CalendarTests
{
    private static TableComposable Calendar() => new()
    {
        Kind = "calendar", Start = "START_DATE", End = "END_DATE", Title = "TITLE", Category = "CATEGORY",
        Layout = "week", WeekStart = "sunday",
    };

    private static ReportState Document(params TableComposable[] composables) => new()
    {
        ActiveTable = "events",
        Tables = new() { ["events"] = new() { From = "definition", Composables = [.. composables] } },
        Range = new() { From = "2026-01-01", To = "2026-01-31" },
    };

    private static async Task<CompiledComposableTable> Compile(
        ReportState document, ReportDialect dialect = ReportDialect.Sqlite)
    {
        var definition = new ReportDefinition
        {
            Name = "test", Dialect = dialect, Sql = "SELECT * FROM EVENTS",
            Columns = new()
            {
                ["NOFILTER"] = new() { Filterable = false },
                ["NOSORT"] = new() { Sortable = false },
            },
        };
        var columns = new (string Name, Type Type)[]
        {
            ("START_DATE", typeof(DateTime)), ("END_DATE", typeof(DateTime)),
            ("TITLE", typeof(string)), ("CATEGORY", typeof(int)), ("BLOB", typeof(byte[])),
            ("NOFILTER", typeof(DateTime)), ("NOSORT", typeof(DateTime)),
        };
        var schema = ReportSchema.Create("test",
            columns.Select(c => new ColumnModel { Name = c.Name, Label = c.Name, ClrType = c.Type }).ToList());
        var compiler = new ComposableTableCompiler(definition, document, schema, DateTime.UtcNow,
            (_, _, _, _, _) => throw new InvalidOperationException("No pivot expected."));
        return compiler.CompleteForTarget(await compiler.Compile(document.ActiveTable!, default));
    }

    [Theory]
    [InlineData("start", null, "start requires a column")]
    [InlineData("start", "unknown", "unknown column 'unknown'")]
    [InlineData("start", "TITLE", "start must be a filterable and sortable date column")]
    [InlineData("start", "NOFILTER", "start must be a filterable and sortable date column")]
    [InlineData("start", "NOSORT", "start must be a filterable and sortable date column")]
    [InlineData("end", "unknown", "unknown column 'unknown'")]
    [InlineData("end", "TITLE", "end must be a filterable date column")]
    [InlineData("end", "NOFILTER", "end must be a filterable date column")]
    [InlineData("title", null, "title requires a column")]
    [InlineData("title", "unknown", "unknown column 'unknown'")]
    [InlineData("title", "BLOB", "title must be a text, number, date or bool column")]
    [InlineData("category", "unknown", "unknown column 'unknown'")]
    [InlineData("category", "START_DATE", "category must be a text, number or bool column")]
    [InlineData("category", "BLOB", "category must be a text, number or bool column")]
    [InlineData("layout", "agenda", "layout must be month, week or list")]
    [InlineData("weekStart", "tuesday", "weekStart must be monday or sunday")]
    public async Task Invalid_role_has_a_document_path(string field, string? value, string message)
    {
        var calendar = Calendar();
        switch (field)
        {
            case "start": calendar.Start = value; break;
            case "end": calendar.End = value; break;
            case "title": calendar.Title = value; break;
            case "category": calendar.Category = value; break;
            case "layout": calendar.Layout = value; break;
            case "weekStart": calendar.WeekStart = value; break;
        }
        var ex = await Assert.ThrowsAsync<ReportValidationException>(() => Compile(Document(calendar)));
        Assert.Contains(new ValidationError($"tables.events.composables[0].{field}", message), ex.Errors);
    }

    [Theory]
    [InlineData("select")]
    [InlineData("sort")]
    [InlineData("break")]
    [InlineData("aggregate")]
    [InlineData("highlight")]
    [InlineData("group")]
    [InlineData("pivot")]
    [InlineData("chart")]
    [InlineData("calendar")]
    public async Task Incompatible_composable_has_its_path(string kind)
    {
        var ex = await Assert.ThrowsAsync<ReportValidationException>(() =>
            Compile(Document(Calendar(), new TableComposable { Kind = kind })));
        var path = kind is "group" or "pivot" or "chart" ? "tables.events.composables[0]" : "tables.events.composables[1]";
        Assert.Contains(ex.Errors, e => e.Path == path);
    }

    [Theory]
    [InlineData(null, "2026-01-02", "range.from")]
    [InlineData("2026-01-01", null, "range.to")]
    [InlineData("2026-02-29", "2026-03-02", "range.from")]
    [InlineData("2026-01-01", "2026-1-10", "range.to")]
    [InlineData("2026-01-02", "2026-01-02", "range.to")]
    [InlineData("2026-01-03", "2026-01-02", "range.to")]
    [InlineData("2025-01-01", "2026-02-06", "range.to")]
    public async Task Invalid_range_has_a_document_path(string? from, string? to, string path)
    {
        var doc = Document(Calendar());
        doc.Range = new() { From = from, To = to };
        var ex = await Assert.ThrowsAsync<ReportValidationException>(() => Compile(doc));
        Assert.Equal(path, Assert.Single(ex.Errors).Path);
    }

    [Fact]
    public async Task Range_is_request_local_and_not_inherited_by_children()
    {
        var doc = Document(Calendar());
        doc.ActiveTable = "rows";
        doc.Tables!["rows"] = new() { From = "events" };
        doc.Range!.From = "invalid";
        var plan = await Compile(doc);
        Assert.Null(doc.Range);
        Assert.Null(plan.Terminal.Calendar);
        Assert.Null(plan.ExecutionBundle.Limit);
        Assert.Equal(7, plan.Terminal.SelectColumns.Length);
    }

    [Fact]
    public void Resolving_detaches_range_and_calendar_fields()
    {
        var doc = Document(Calendar());
        var copy = ReportStateResolver.Resolve(null, doc);
        var spec = Assert.Single(copy.Tables!["events"].Composables!);
        Assert.Equal(("START_DATE", "END_DATE", "TITLE", "CATEGORY", "week", "sunday"),
            (spec.Start, spec.End, spec.Title, spec.Category, spec.Layout, spec.WeekStart));
        Assert.NotSame(doc.Tables!["events"].Composables![0], spec);
        Assert.NotSame(doc.Range, copy.Range);
        Assert.Equal(("2026-01-01", "2026-01-31"), (copy.Range!.From, copy.Range.To));
    }

    [Theory]
    [InlineData(ReportDialect.Sqlite)]
    [InlineData(ReportDialect.SqlServer)]
    [InlineData(ReportDialect.Oracle)]
    [InlineData(ReportDialect.Oracle11g)]
    [InlineData(ReportDialect.Postgres)]
    public async Task Range_uses_bound_dates_on_main_and_count(ReportDialect dialect)
    {
        foreach (var hasEnd in new[] { false, true })
        {
            var calendar = Calendar();
            if (!hasEnd) calendar.End = null;
            var doc = Document(calendar);
            var plan = await Compile(doc, dialect);
            var compiler = DialectSupport.GetCompiler(dialect);
            var isOracle = dialect is ReportDialect.Oracle or ReportDialect.Oracle11g;
            if (dialect == ReportDialect.Oracle11g)
            {
                var rows = compiler.Compile(plan.ExecutionBundle.MainRows.Query);
                Assert.EndsWith("WHERE ROWNUM <= :p2", rows.Sql);
                Assert.Equal(2001, Convert.ToInt32(rows.Bindings[^1]));
            }
            var start = dialect == ReportDialect.SqlServer ? "[__irc0]" : "\"__irc0\"";
            var end = dialect == ReportDialect.SqlServer ? "[__irc1]" : "\"__irc1\"";
            var last = hasEnd ? $"CASE WHEN {end} IS NULL OR {end} < {start} THEN {start} ELSE {end} END" : start;
            foreach (var query in new[] { plan.ExecutionBundle.Count, plan.ExecutionBundle.MainRows.Query })
            {
                var sql = compiler.Compile(query);
                var dates = sql.NamedBindings.Where(p => p.Value is DateOnly or DateTime).ToArray();
                Assert.Equal(2, dates.Length);
                var prefix = isOracle ? ":" : "@";
                var to = prefix + dates[0].Key.TrimStart('@', ':');
                var from = prefix + dates[1].Key.TrimStart('@', ':');
                Assert.Contains($"{start} < {to} AND {last} >= {from}", sql.Sql);
                Assert.Equal(new DateOnly(2026, 1, 31), Civil(dates[0].Value));
                Assert.Equal(new DateOnly(2026, 1, 1), Civil(dates[1].Value));
            }
        }

        static DateOnly Civil(object value) => value is DateTime date ? DateOnly.FromDateTime(date) : (DateOnly)value;
    }
}
