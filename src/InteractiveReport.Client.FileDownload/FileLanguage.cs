using System.Globalization;
using System.Text.RegularExpressions;
using InteractiveReport.Core.Formatting;
using InteractiveReport.Core.Model;

namespace InteractiveReport.Client.FileDownload;

/// <summary>
/// The words that a report file adds to the data, in the two packaged languages. The French ones are those of
/// the browser's own catalog, so that a file names a total as the page does.
/// </summary>
internal sealed partial class FileLanguage
{
    public static readonly FileLanguage English = new(FormatLanguage.English)
    {
        AllRows = "All matching rows",
        CurrentPage = index => FormattableString.Invariant($"Current page ({index})"),
        RowCount = (rows, total) => FormattableString.Invariant($"{rows} of {total} rows"),
        Ignored = "Some saved settings no longer apply: ",
        ChartData = "Chart data",
        Summary = "Summary",
        Subtotal = "Subtotal",
        NoRows = "No matching rows.",
        Sheet = "Report",
        Colon = ":",
        // A raw value was written as .NET writes it, and stays so.
        Yes = "True",
        No = "False",
        FunctionLabel = function => function switch
        {
            "avg" => "Average",
            "countDistinct" => "Count Distinct",
            _ => char.ToUpperInvariant(function[0]) + function[1..],
        },
        FunctionInText = function => function,
        Heading = label => label,
    };

    public static readonly FileLanguage CanadianFrench = new(FormatLanguage.CanadianFrench)
    {
        AllRows = "Toutes les lignes correspondantes",
        CurrentPage = index => $"Page actuelle ({FrenchCount(index)})",
        RowCount = (rows, total) => $"{FrenchCount(rows)} {(rows < 2 ? "ligne" : "lignes")} sur {FrenchCount(total)}",
        Ignored = "Certains paramètres enregistrés ne s’appliquent plus\u00A0: ",
        ChartData = "Données du graphique",
        Summary = "Sommaire",
        Subtotal = "Sous-total",
        NoRows = "Aucune ligne correspondante.",
        Sheet = "Rapport",
        Colon = "\u00A0:",
        Yes = "vrai",
        No = "faux",
        FunctionLabel = FrenchFunction,
        FunctionInText = function => FrenchFunction(function) is { } label ? char.ToLowerInvariant(label[0]) + label[1..] : function,
        Heading = FrenchHeading,
    };

    private FileLanguage(FormatLanguage format) => Format = format;

    public FormatLanguage Format { get; }
    public required string AllRows { get; init; }
    public required Func<int, string> CurrentPage { get; init; }
    public required Func<long, long, string> RowCount { get; init; }
    public required string Ignored { get; init; }
    public required string ChartData { get; init; }
    public required string Summary { get; init; }
    public required string Subtotal { get; init; }
    public required string NoRows { get; init; }
    /// <summary>Names an Excel sheet whose report title cannot.</summary>
    public required string Sheet { get; init; }
    public required string Colon { get; init; }
    public required string Yes { get; init; }
    public required string No { get; init; }
    /// <summary>Names an aggregate function at the start of a label.</summary>
    public required Func<string, string> FunctionLabel { get; init; }
    /// <summary>Names an aggregate function inside a line of text.</summary>
    public required Func<string, string> FunctionInText { get; init; }
    /// <summary>Rewrites a heading that the server made up, such as <c>sum(Amount)</c>.</summary>
    public required Func<string, string> Heading { get; init; }

    public static FileLanguage For(CultureInfo? culture)
        => FormatLanguage.For(culture) == FormatLanguage.CanadianFrench ? CanadianFrench : English;

    /// <summary>Writes a value without a format mask as HTML shows it.</summary>
    public string Text(object? value) => value switch
    {
        null => "",
        CsvFormattedValue formatted => formatted.Text,
        bool boolean => boolean ? Yes : No,
        DateTime date => date.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture),
        DateTimeOffset date => date.ToString("yyyy-MM-dd HH:mm:ss zzz", CultureInfo.InvariantCulture),
        DateOnly date => date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
        IFormattable formatted when ColumnModel.GetKind(value.GetType()) == ColumnKind.Number
            => Format.Localize(formatted.ToString(null, CultureInfo.InvariantCulture)),
        IFormattable formatted => formatted.ToString(null, CultureInfo.InvariantCulture),
        _ => value.ToString() ?? "",
    };

    private static string FrenchCount(long count)
        => FormatLanguage.CanadianFrench.Localize(count.ToString("N0", CultureInfo.InvariantCulture));

    private static string FrenchFunction(string function) => function switch
    {
        "sum" => "Somme",
        "avg" => "Moyenne",
        "median" => "Médiane",
        "min" => "Minimum",
        "max" => "Maximum",
        "count" => "Nombre",
        "countDistinct" => "Nombre distinct",
        _ => function,
    };

    private static string FrenchHeading(string label)
    {
        if (label == "Count") return "Nombre";
        var match = GeneratedHeading().Match(label);
        return match.Success
            ? $"{match.Groups["key"].Value}{FrenchFunction(match.Groups["function"].Value)} de {match.Groups["column"].Value}"
            : label;
    }

    // The server writes function(Column), after the column key and a dot in a pivot with several metrics.
    [GeneratedRegex(@"\A(?<key>.* · )?(?<function>sum|avg|median|min|max|count|countDistinct)\((?<column>.*)\)\z", RegexOptions.Singleline)]
    private static partial Regex GeneratedHeading();
}
