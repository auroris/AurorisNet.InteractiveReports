using System.Globalization;
using System.Text.Json;
using InteractiveReport.Core.Formatting;
using InteractiveReport.Core.Model;

namespace InteractiveReport.Client.FileDownload;

/// <summary>A visible, CSV-oriented projection of an ordinary report query result.</summary>
public sealed record CsvReportTable(
    IReadOnlyList<ColumnInfo> Columns,
    IReadOnlyList<IReadOnlyDictionary<string, object?>> Rows);

/// <summary>A cell before formatting: the stored value, the type of its column and the mask it is shown with.</summary>
internal sealed record ReportFileCell(object? Value, string Type, string? Mask);

/// <summary>
/// Applies report-document presentation choices to the tabular CSV projection. This is
/// deliberately owned by the file client rather than the query engine: Core returns raw
/// values and presentation metadata, while the client decides how those values fit a file.
/// </summary>
public static class CsvReportPresentation
{
    private static readonly string[] TotalFunctionOrder =
        ["sum", "avg", "median", "min", "max", "count", "countDistinct"];

    /// <summary>
    /// Relabels visible columns, applies display masks and file-appropriate renderer
    /// semantics, removes hidden renderer inputs, and materializes requested pivot totals.
    /// Links become their displayed text, images become their URL, and actions become their
    /// label. Browser HTML and CSS have no CSV representation and are never emitted.
    /// </summary>
    public static CsvReportTable Render(ReportResult result)
        => Render(result, culture: null);

    /// <summary>
    /// Projects the same table with the headings and total labels that the server makes up, such as
    /// <c>sum(Amount)</c>, in the language of a culture. Values keep their invariant form, because a CSV file is
    /// read by programs.
    /// </summary>
    /// <param name="result">The report result to project.</param>
    /// <param name="culture">A French culture for Canadian French words; any other, or null, for English ones.</param>
    /// <returns>The visible columns and the rows, formatted one at a time as they are read.</returns>
    public static CsvReportTable Render(ReportResult result, CultureInfo? culture)
        => Render(result, FileLanguage.For(culture), FormatLanguage.English);

    /// <summary>Projects a result with its words in one language and its values formatted in another.</summary>
    internal static CsvReportTable Render(ReportResult result, FileLanguage words, FormatLanguage values)
        => Render(result, words, values, typed: false);

    /// <summary>
    /// Projects a result with every cell as a <see cref="ReportFileCell"/>, which keeps the stored value beside
    /// its mask, for a format that has numbers and dates of its own.
    /// </summary>
    internal static CsvReportTable RenderTyped(ReportResult result, FileLanguage words)
        => Render(result, words, words.Format, typed: true);

    private static CsvReportTable Render(ReportResult result, FileLanguage words, FormatLanguage values, bool typed)
    {
        ArgumentNullException.ThrowIfNull(result);

        var presentation = ResolvePresentation(result.Document, result.ConfiguredLabels, words);
        var metadata = result.AvailableColumns
            .Concat(result.Columns)
            .GroupBy(column => column.Name, StringComparer.OrdinalIgnoreCase)
            .ToDictionary(group => group.Key, group => group.Last(), StringComparer.OrdinalIgnoreCase);
        var columns = result.Columns
            .Select(column => presentation.Labels.TryGetValue(column.Name, out var label)
                ? column with { Label = label }
                : presentation.Generated.Contains(column.Name)
                    ? column with { Label = words.Heading(column.Label) }
                    : column)
            .ToArray();
        var totals = PivotTotals(result, columns, presentation.Pivot, words);
        var sourceRows = result.Rows.Concat(totals);
        // Only text has to be told apart as whole or decimal; a typed cell keeps its number.
        var decimalColumns = columns
            .Where(column => !typed && IsNumber(column)
                && sourceRows.Any(row => row.TryGetValue(column.Name, out var value) && HasFraction(value)))
            .Select(column => column.Name)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);

        var rows = new ProjectedRows(result.Rows, totals, row =>
        {
            var rendered = new Dictionary<string, object?>(columns.Length, StringComparer.OrdinalIgnoreCase);
            foreach (var column in columns)
            {
                row.TryGetValue(column.Name, out var value);
                presentation.Formats.TryGetValue(column.Name, out var format);
                rendered[column.Name] = RenderValue(
                    metadata,
                    presentation.Formats,
                    row,
                    column,
                    value,
                    format,
                    decimalColumns.Contains(column.Name),
                    values,
                    typed);
            }
            return (IReadOnlyDictionary<string, object?>)rendered;
        });

        return new CsvReportTable(columns, rows);
    }

    private static object? RenderValue(
        IReadOnlyDictionary<string, ColumnInfo> metadata,
        IReadOnlyDictionary<string, ColumnFormat> formats,
        IReadOnlyDictionary<string, object?> row,
        ColumnInfo column,
        object? value,
        ColumnFormat? format,
        bool decimalColumn,
        FormatLanguage language,
        bool typed)
    {
        var renderer = format?.DisplayAs?.Trim();
        if (string.Equals(renderer, "action", StringComparison.OrdinalIgnoreCase))
            return typed ? new ReportFileCell(value, column.Type, null) : value;

        if (string.Equals(renderer, "image", StringComparison.OrdinalIgnoreCase))
        {
            var url = SourceValue(row, format!.UrlColumn, column.Name);
            var text = RawString(url).Trim();
            return IsAllowedUrl(text, image: true)
                ? text
                : typed
                    ? new ReportFileCell(value, column.Type, format.Mask)
                    : Formatted(value, RenderText(value, column, decimalColumn, format.Mask, language));
        }

        if (string.Equals(renderer, "link", StringComparison.OrdinalIgnoreCase))
        {
            var url = RawString(SourceValue(row, format!.UrlColumn, column.Name)).Trim();
            var textName = string.IsNullOrWhiteSpace(format.TextColumn)
                ? column.Name
                : format.TextColumn.Trim();
            var textValue = SourceValue(row, textName, column.Name);
            var textColumn = metadata.TryGetValue(textName, out var known)
                ? known
                : new ColumnInfo(textName, textName, "other", false);
            formats.TryGetValue(textColumn.Name, out var textFormat);
            if (string.Equals(textColumn.Name, column.Name, StringComparison.OrdinalIgnoreCase))
                textFormat = format;
            var text = RenderText(
                textValue,
                textColumn,
                string.Equals(textColumn.Name, column.Name, StringComparison.OrdinalIgnoreCase)
                    ? decimalColumn
                    : HasFraction(textValue),
                textFormat?.Mask,
                language);
            if (string.IsNullOrEmpty(text))
                return IsAllowedUrl(url, image: false)
                    ? url
                    : text;
            return typed
                ? new ReportFileCell(textValue, textColumn.Type, textFormat?.Mask)
                : Formatted(textValue, text);
        }

        if (typed) return new ReportFileCell(value, column.Type, format?.Mask);
        return format?.Mask is null
            ? value
            : Formatted(value, RenderText(value, column, decimalColumn, format.Mask, language));
    }

    /// <summary>
    /// Marks text rendered from a typed source so the writer exempts it from the formula guard;
    /// text rendered from text stays text.
    /// </summary>
    private static object? Formatted(object? source, string? text)
        => text is null || source is string or char
            ? text
            : new CsvFormattedValue(text);

    private static object? SourceValue(
        IReadOnlyDictionary<string, object?> row,
        string? requested,
        string fallback)
    {
        var name = string.IsNullOrWhiteSpace(requested) ? fallback : requested.Trim();
        return row.TryGetValue(name, out var value) ? value : null;
    }

    private static string? RenderText(
        object? value,
        ColumnInfo column,
        bool decimalColumn,
        string? mask,
        FormatLanguage language)
    {
        if (value is null) return null;

        if (IsNumber(column) && TryDecimal(value, out var number))
        {
            var masked = FormatCodes.FormatNumber(number, mask, language);
            if (masked is not null)
                return masked;
            var unmasked = !decimalColumn && decimal.Truncate(number) == number
                ? number.ToString("0", CultureInfo.InvariantCulture)
                : language.Localize(number.ToString("N2", CultureInfo.InvariantCulture));
            return unmasked;
        }

        if (IsDate(column) && TryDate(value, out var date))
        {
            return FormatCodes.FormatDate(date, mask, language)
                ?? (date.TimeOfDay == TimeSpan.Zero
                    ? date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)
                    : date.ToString("yyyy-MM-dd HH:mm:ss", CultureInfo.InvariantCulture));
        }

        return value switch
        {
            bool boolean => boolean ? "true" : "false",
            string text => text,
            char character => character.ToString(),
            IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture) ?? "",
            _ => value.ToString() ?? "",
        };
    }

    private static Presentation ResolvePresentation(
        ReportState? document,
        IReadOnlyDictionary<string, string> configuredLabels,
        FileLanguage words)
    {
        var chain = TableChain(document);
        var generated = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var labels = new Dictionary<string, string>(configuredLabels, StringComparer.OrdinalIgnoreCase);
        var formats = new Dictionary<string, ColumnFormat>(StringComparer.OrdinalIgnoreCase);
        TableComposable? lastShape = null;

        for (var index = 0; index < chain.Count; index++)
        {
            var table = chain[index];
            labels = ProjectLabels(labels, table, words);
            generated = GeneratedHeadings(generated, table);
            if (index > 0)
            {
                formats = ProjectFormats(formats, table);
            }

            foreach (var composable in table.Composables ?? [])
            {
                var kind = composable.Kind.Trim();
                if (kind.Equals("group", StringComparison.OrdinalIgnoreCase)
                    || kind.Equals("pivot", StringComparison.OrdinalIgnoreCase)
                    || kind.Equals("chart", StringComparison.OrdinalIgnoreCase))
                    lastShape = composable;

                if (kind.Equals("labels", StringComparison.OrdinalIgnoreCase)
                    && composable.Labels is { } localLabels)
                {
                    if (localLabels.Count == 0) labels.Clear();
                    foreach (var (name, label) in localLabels)
                        labels[name] = label;
                }
                else if (kind.Equals("formats", StringComparison.OrdinalIgnoreCase)
                         && composable.Formats is { } localFormats)
                {
                    if (localFormats.Count == 0) formats.Clear();
                    foreach (var (name, format) in localFormats)
                        formats[name] = Copy(format);
                }
            }
        }

        return new Presentation(labels, formats, lastShape, generated);
    }

    private static Dictionary<string, string> ProjectLabels(
        IReadOnlyDictionary<string, string> inherited,
        ReportTable table,
        FileLanguage words)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var column in table.Schema ?? [])
        {
            if (inherited.TryGetValue(column.Name, out var same))
            {
                result[column.Name] = same;
                continue;
            }

            var source = LabelSource(table, column);
            if (source is null || !inherited.TryGetValue(source, out var sourceLabel))
                continue;
            result[column.Name] = words.Heading(ReplaceAggregateSource(column.Label, sourceLabel));
        }
        return result;
    }

    /// <summary>
    /// Names the columns whose own label was made up from an aggregate: the count and the metrics of a shape,
    /// and those that a later table passes on.
    /// </summary>
    private static HashSet<string> GeneratedHeadings(IReadOnlySet<string> inherited, ReportTable table)
    {
        var shape = Shape(table);
        var metrics = (shape?.Values ?? []).Select(metric => metric.Id).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var dimensions = (shape?.By ?? []).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var group = shape?.Kind.Trim().Equals("group", StringComparison.OrdinalIgnoreCase) == true;
        return (table.Schema ?? [])
            .Where(column => shape is null
                ? inherited.Contains(column.Name)
                // One pivot metric leaves a cell with its key alone, which is data.
                : column.PivotMetricId is not null ? metrics.Count > 1
                : metrics.Contains(column.Name) || group && !dimensions.Contains(column.Name) && !column.Computed)
            .Select(column => column.Name)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
    }

    private static TableComposable? Shape(ReportTable table)
        => (table.Composables ?? []).LastOrDefault(composable =>
        {
            var kind = composable.Kind.Trim();
            return kind.Equals("group", StringComparison.OrdinalIgnoreCase)
                || kind.Equals("pivot", StringComparison.OrdinalIgnoreCase)
                || kind.Equals("chart", StringComparison.OrdinalIgnoreCase);
        });

    private static Dictionary<string, ColumnFormat> ProjectFormats(
        IReadOnlyDictionary<string, ColumnFormat> inherited,
        ReportTable table)
    {
        var result = new Dictionary<string, ColumnFormat>(StringComparer.OrdinalIgnoreCase);
        foreach (var column in table.Schema ?? [])
        {
            var source = column.FormatSource ?? column.Name;
            if (!inherited.TryGetValue(source, out var format) || string.IsNullOrWhiteSpace(format.Mask))
                continue;
            result[column.Name] = new ColumnFormat { Mask = format.Mask };
        }
        return result;
    }

    private static string? LabelSource(ReportTable table, ColumnInfo column)
    {
        if (column.FormatSource is not null) return column.FormatSource;
        var shape = Shape(table);
        if (shape is null) return column.Name;

        if (shape.Kind.Equals("group", StringComparison.OrdinalIgnoreCase))
            return shape.Values?.FirstOrDefault(metric =>
                metric.Id.Equals(column.Name, StringComparison.OrdinalIgnoreCase))?.Col
                ?? column.Name;
        if (shape.Kind.Equals("pivot", StringComparison.OrdinalIgnoreCase)
            && column.PivotMetricId is { } metricId)
            return shape.Values?.FirstOrDefault(metric =>
                metric.Id.Equals(metricId, StringComparison.OrdinalIgnoreCase))?.Col;
        if (shape.Kind.Trim().Equals("chart", StringComparison.OrdinalIgnoreCase)
            && shape.Values?.FirstOrDefault(metric => metric.Id.Equals(column.Name, StringComparison.OrdinalIgnoreCase)) is { } chartMetric)
            return chartMetric.Col;
        return column.Name;
    }

    private static IReadOnlyList<IReadOnlyDictionary<string, object?>> PivotTotals(
        ReportResult result,
        IReadOnlyList<ColumnInfo> columns,
        TableComposable? lastShape,
        FileLanguage words)
    {
        if (lastShape is null
            || !lastShape.Kind.Trim().Equals("pivot", StringComparison.OrdinalIgnoreCase)
            || lastShape.Totals is not true
            || result.Aggregates.Count == 0)
            return [];

        var visible = columns.Select(column => column.Name)
            .ToHashSet(StringComparer.OrdinalIgnoreCase);
        var dimensions = (lastShape.Rows ?? [])
            .Where(visible.Contains)
            .ToArray();
        var firstDimension = dimensions.FirstOrDefault();
        var metricFunctions = (lastShape.Values ?? [])
            .ToDictionary(
                metric => metric.Id,
                metric => JsonNamingPolicy.CamelCase.ConvertName(metric.Fn!.Value.ToString()),
                StringComparer.OrdinalIgnoreCase);

        var totals = new List<IReadOnlyDictionary<string, object?>>();
        foreach (var function in TotalFunctionOrder)
        {
            var total = new Dictionary<string, object?>(StringComparer.OrdinalIgnoreCase);
            foreach (var dimension in dimensions)
                total[dimension] = dimension.Equals(firstDimension, StringComparison.OrdinalIgnoreCase)
                    ? words.FunctionLabel(function) + words.Colon
                    : null;

            var hasValue = false;
            foreach (var column in columns)
            {
                var expected = column.PivotMetricId switch
                {
                    "__count" => "count",
                    { } metric when metricFunctions.TryGetValue(metric, out var name) => name,
                    _ => null,
                };
                if (!string.Equals(expected, function, StringComparison.OrdinalIgnoreCase)
                    || !result.Aggregates.TryGetValue(column.Name, out var byFunction)
                    || !byFunction.TryGetValue(function, out var value))
                    continue;
                total[column.Name] = value;
                hasValue = true;
            }
            if (hasValue) totals.Add(total);
        }
        return totals;
    }

    private static IReadOnlyList<ReportTable> TableChain(ReportState? document)
    {
        if (document?.Tables is not { Count: > 0 } tables
            || string.IsNullOrWhiteSpace(document.ActiveTable))
            return [];

        var lookup = tables.ToDictionary(pair => pair.Key, pair => pair.Value, StringComparer.OrdinalIgnoreCase);
        var chain = new List<ReportTable>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var current = document.ActiveTable;
        while (!string.IsNullOrWhiteSpace(current)
               && seen.Add(current)
               && lookup.TryGetValue(current, out var table))
        {
            chain.Add(table);
            if (string.Equals(table.From, "definition", StringComparison.OrdinalIgnoreCase))
                break;
            current = table.From;
        }
        chain.Reverse();
        return chain;
    }

    private static string ReplaceAggregateSource(string label, string sourceLabel)
    {
        var open = label.LastIndexOf('(');
        var close = open < 0 ? -1 : label.IndexOf(')', open + 1);
        return close > open
            ? $"{label[..(open + 1)]}{sourceLabel}{label[close..]}"
            : label;
    }

    private static ColumnFormat Copy(ColumnFormat source) => new()
    {
        Mask = source.Mask,
        Align = source.Align,
        Bold = source.Bold,
        Italic = source.Italic,
        Fg = source.Fg,
        Bg = source.Bg,
        Classes = source.Classes?.ToList(),
        DisplayAs = source.DisplayAs,
        UrlColumn = source.UrlColumn,
        TextColumn = source.TextColumn,
        Command = source.Command,
        KeyColumn = source.KeyColumn,
    };

    private static bool IsAllowedUrl(string value, bool image)
    {
        if (value.Length == 0 || value.Any(char.IsControl)) return false;
        var colon = value.IndexOf(':');
        var delimiter = value.IndexOfAny(['/', '?', '#']);
        if (colon > 0 && (delimiter < 0 || colon < delimiter))
        {
            var scheme = value[..colon];
            if (!char.IsAsciiLetter(scheme[0])
                || scheme.Skip(1).Any(character =>
                    !char.IsAsciiLetterOrDigit(character) && character is not '+' and not '-' and not '.'))
                return false;
            if (!Uri.TryCreate(value, UriKind.Absolute, out _)) return false;
            return scheme.Equals("http", StringComparison.OrdinalIgnoreCase)
                || scheme.Equals("https", StringComparison.OrdinalIgnoreCase)
                || (!image && (scheme.Equals("mailto", StringComparison.OrdinalIgnoreCase)
                    || scheme.Equals("tel", StringComparison.OrdinalIgnoreCase)));
        }
        return Uri.TryCreate(value, UriKind.Relative, out _);
    }

    private static string RawString(object? value) => value switch
    {
        null => "",
        DateTime date => date.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture),
        bool boolean => boolean ? "true" : "false",
        IFormattable formattable => formattable.ToString(null, CultureInfo.InvariantCulture) ?? "",
        _ => value.ToString() ?? "",
    };

    private static bool IsNumber(ColumnInfo column)
        => column.Type.Equals("number", StringComparison.OrdinalIgnoreCase);

    private static bool IsDate(ColumnInfo column)
        => column.Type.Equals("date", StringComparison.OrdinalIgnoreCase);

    private static bool HasFraction(object? value)
        => TryDecimal(value, out var number) && decimal.Truncate(number) != number;

    private static bool TryDecimal(object? value, out decimal number)
    {
        try
        {
            // From .NET 11 a conversion gives the decimal of the exact binary value, 0.1000000000000000055511151231 for 0.1.
            number = value is double or float
                ? decimal.Parse(((IFormattable)value).ToString(value is float ? "G7" : "G15", CultureInfo.InvariantCulture),
                    NumberStyles.Float, CultureInfo.InvariantCulture)
                : Convert.ToDecimal(value, CultureInfo.InvariantCulture);
            return true;
        }
        catch (Exception exception) when (exception is FormatException or InvalidCastException or OverflowException)
        {
            number = 0;
            return false;
        }
    }

    private static bool TryDate(object value, out DateTime date)
    {
        if (value is DateTime typed)
        {
            date = typed;
            return true;
        }
        if (value is DateTimeOffset offset)
        {
            date = offset.DateTime;
            return true;
        }
        if (value is DateOnly dateOnly)
        {
            date = dateOnly.ToDateTime(TimeOnly.MinValue);
            return true;
        }
        return DateTime.TryParse(
            value.ToString(),
            CultureInfo.InvariantCulture,
            DateTimeStyles.AllowWhiteSpaces,
            out date);
    }

    // Preserve indexed access for presentation clients while formatting one row at a time.
    private sealed class ProjectedRows(
        IReadOnlyList<IReadOnlyDictionary<string, object?>> values,
        IReadOnlyList<IReadOnlyDictionary<string, object?>> totals,
        Func<IReadOnlyDictionary<string, object?>, IReadOnlyDictionary<string, object?>> format)
        : IReadOnlyList<IReadOnlyDictionary<string, object?>>
    {
        public int Count => values.Count + totals.Count;
        public IReadOnlyDictionary<string, object?> this[int index]
            => format(index < values.Count ? values[index] : totals[index - values.Count]);

        public IEnumerator<IReadOnlyDictionary<string, object?>> GetEnumerator()
        {
            for (var index = 0; index < Count; index++) yield return this[index];
        }

        System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
    }

    private sealed record Presentation(
        IReadOnlyDictionary<string, string> Labels,
        IReadOnlyDictionary<string, ColumnFormat> Formats,
        TableComposable? Pivot,
        IReadOnlySet<string> Generated);
}
