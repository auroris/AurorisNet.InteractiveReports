using System.Globalization;
using System.Text;
using InteractiveReport.Client.FileDownload;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Expressions;
using InteractiveReport.Core.Formatting;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using static InteractiveReport.Core.Tests.TestFixtures;

namespace InteractiveReport.Core.Tests;

/// <summary>
/// The engine reads and writes numbers and dates in one fixed form whatever culture the request
/// thread carries. The packaged pages negotiate Canadian French, and a host may localize requests,
/// so the same checks run under cultures whose decimal separator is a comma, and under Turkish,
/// whose casing of the letter i breaks culture-sensitive keyword and function lookups.
/// </summary>
public sealed class CultureInvarianceTests(SqliteE2EFixture database) : IClassFixture<SqliteE2EFixture>
{
    private static readonly IReadOnlyDictionary<string, object?> NoParams = new Dictionary<string, object?>();

    [Theory]
    [InlineData("fr-CA")]
    [InlineData("de-DE")]
    [InlineData("tr-TR")]
    public async Task Output_and_parsing_do_not_follow_the_thread_culture(string name)
    {
        var culture = CultureInfo.GetCultureInfo(name);
        // The premise of the test: this culture writes a decimal comma when nothing says otherwise.
        Assert.Equal("1234,5", 1234.5m.ToString(culture));
        var previousCulture = CultureInfo.CurrentCulture;
        var previousUiCulture = CultureInfo.CurrentUICulture;
        CultureInfo.CurrentCulture = culture;
        CultureInfo.CurrentUICulture = culture;
        try
        {
            ColumnInfo[] columns =
            [
                new("NAME", "Name", "text", false),
                new("AMOUNT", "Amount", "number", false),
                new("AT", "At", "date", false),
            ];
            var bytes = CsvWriter.Write(columns,
            [
                new Dictionary<string, object?> { ["NAME"] = "I", ["AMOUNT"] = 1234.5m, ["AT"] = new DateTime(2026, 8, 5, 14, 30, 0) },
                new Dictionary<string, object?> { ["NAME"] = "i", ["AMOUNT"] = -0.25d, ["AT"] = new DateOnly(2026, 8, 5) },
            ]);
            Assert.Equal(
                "Name,Amount,At\r\nI,1234.5,2026-08-05 14:30:00\r\ni,-0.25,2026-08-05\r\n",
                Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3));

            Assert.Equal("1,234.57", FormatCodes.FormatNumber(1234.567m, "#,##0.00"));
            Assert.Equal("August 7, 2026", FormatCodes.FormatDate(new DateTime(2026, 8, 7), "mmmm d, yyyy"));

            var schema = OrdersSchema.ToDictionary(column => column.Name, StringComparer.OrdinalIgnoreCase);
            var (value, valueError) = ExprParser.Parse("amount * 1.5", schema);
            Assert.Null(valueError);
            var (_, bindings) = ExprEmitter.Emit(value!, ReportDialect.Sqlite, DateTime.UnixEpoch);
            Assert.Equal([1.5m], bindings);
            // Lower-case keywords and function names hold an i that Turkish upper-cases to a dotted capital.
            var (condition, conditionError) = ExprParser.ParseCondition(
                "in_list(amount, 1.5, 2) and notes is null", schema);
            Assert.Null(conditionError);
            Assert.NotNull(condition);

            var result = await new ReportExecutor(database, new SchemaCache()).Query(
                new ReportDefinition
                {
                    Name = "culture",
                    Connection = "E2E",
                    Dialect = ReportDialect.Sqlite,
                    Sql = "SELECT ORDER_ID, CUSTOMER, AMOUNT FROM ORDERS",
                },
                Doc(source: new StageLayer
                {
                    Computed = [new ComputedColumn { Id = "ir1", Expr = "AMOUNT * 1.5" }],
                    Filters = [Filter("AMOUNT > 7500.5")],
                    Sorts = [new SortRule { Col = "ORDER_ID" }],
                }),
                NoParams,
                TestContext.Current.CancellationToken);
            Assert.Equal(
                [13500m, 18000m],
                result.Rows.Select(row => Convert.ToDecimal(row["ir1"], CultureInfo.InvariantCulture)));
        }
        finally
        {
            CultureInfo.CurrentCulture = previousCulture;
            CultureInfo.CurrentUICulture = previousUiCulture;
        }
    }
}
