using InteractiveReport.Core.Expressions;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Validation;

namespace InteractiveReport.Core.Tests;

public sealed class LanguageCatalogTests
{
    [Fact]
    public void Expression_catalog_lists_every_function_the_parser_accepts_in_name_order()
    {
        // The schema response sends this list to clients as the expression vocabulary. A function
        // that drops out of it, or a new one, changes the protocol and belongs in this list.
        Assert.Equal(
            [
                "ABS", "COALESCE", "CONCAT", "CONTAINS", "DATE_TRUNC", "DAY", "ENDS_WITH", "IN_LIST",
                "LENGTH", "LOWER", "MONTH", "NOW", "ROUND", "STARTS_WITH", "SUBSTR", "TO_DATE",
                "TO_STRING", "TRIM", "UPPER", "WILDCARD_MATCH", "YEAR",
            ],
            ExpressionLanguageCatalog.Functions);
    }

    [Fact]
    public void Aggregate_catalog_matches_validator_compatibility()
    {
        Assert.Equal(
            ["sum", "avg", "median", "min", "max", "count", "countDistinct"],
            AggregateCatalog.FunctionsByColumnType["number"]);
        Assert.Equal(
            ["count", "countDistinct"],
            AggregateCatalog.FunctionsByColumnType["bool"]);
        Assert.False(AggregateCatalog.IsCompatible(ColumnKind.Text, AggregateFn.Sum));
        Assert.False(AggregateCatalog.IsCompatible(ColumnKind.Text, AggregateFn.Median));
    }
}
