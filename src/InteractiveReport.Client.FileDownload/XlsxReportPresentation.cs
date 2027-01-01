using System.Globalization;
using System.IO.Compression;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml;
using InteractiveReport.Core.Formatting;
using InteractiveReport.Core.Model;

namespace InteractiveReport.Client.FileDownload;

/// <summary>
/// Writes a report result as an Excel workbook with one sheet. Numbers and dates are written as such, with the
/// report's masks as their number formats, so they can be summed and sorted. Text is written as text, so a
/// phone number keeps its leading zero and text that looks like a formula is never one.
/// </summary>
public static partial class XlsxReportPresentation
{
    /// <summary>The media type of a workbook.</summary>
    public const string ContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    /// <summary>The most rows, headings included, that an Excel sheet holds.</summary>
    public const int MaximumRows = 1_048_576;
    /// <summary>The most columns that an Excel sheet holds.</summary>
    public const int MaximumColumns = 16_384;
    /// <summary>The most characters that an Excel cell holds. Longer text is cut and ends with an ellipsis.</summary>
    public const int MaximumCellCharacters = 32_767;

    private const string Main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    private const string OfficeRelations = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    private const string PackageRelations = "http://schemas.openxmlformats.org/package/2006/relationships";

    // Excel keeps 15 significant digits of a number.
    private const int ExactDigits = 15;
    // Compressed output is handed on in pieces of about this size.
    private const int DrainBytes = 64 * 1024;
    private const int SampledRows = 200;

    private static readonly DateTime Epoch = new(1899, 12, 30);
    // Excel counts a February 29, 1900 that never was, so an earlier date has no number that every program reads alike.
    private static readonly DateTime FirstDate = new(1900, 3, 1);

    /// <summary>Throws when the result does not fit on one sheet.</summary>
    /// <param name="result">The result that would be written.</param>
    /// <exception cref="XlsxReportLimitException">Thrown when the result has more rows or columns than a sheet holds.</exception>
    public static void EnsureFits(ReportResult result)
    {
        ArgumentNullException.ThrowIfNull(result);
        EnsureFits(CsvReportPresentation.RenderTyped(result, FileLanguage.English));
    }

    private static void EnsureFits(CsvReportTable table)
    {
        if (table.Rows.Count >= MaximumRows || table.Columns.Count > MaximumColumns)
            throw new XlsxReportLimitException();
    }

    /// <summary>Writes the workbook, formatting one row at a time.</summary>
    /// <param name="destination">The stream that receives the file. It is written asynchronously only, and stays open.</param>
    /// <param name="title">The name of the sheet and the title of the workbook.</param>
    /// <param name="result">The report result to write.</param>
    /// <param name="culture">A French culture for Canadian French headings; any other, or null, for English ones.</param>
    /// <param name="ct">Signals that the operation should be canceled.</param>
    /// <exception cref="XlsxReportLimitException">Thrown before anything is written when the result does not fit on one sheet.</exception>
    public static async Task WriteToAsync(
        Stream destination,
        string title,
        ReportResult result,
        CultureInfo? culture = null,
        CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(destination);
        ArgumentNullException.ThrowIfNull(title);
        ArgumentNullException.ThrowIfNull(result);

        var words = FileLanguage.For(culture);
        var table = CsvReportPresentation.RenderTyped(result, words);
        EnsureFits(table);

        // ZipArchive writes synchronously, which a response stream refuses, so it writes here.
        using var buffer = new DrainStream();
        var styles = new Styles();
        using (var archive = new ZipArchive(buffer, ZipArchiveMode.Create, leaveOpen: true))
        {
            Part(archive, "[Content_Types].xml", WriteContentTypes);
            Part(archive, "_rels/.rels", WritePackageRelations);
            Part(archive, "docProps/core.xml", xml => WriteProperties(xml, title, words.Format.Tag));
            Part(archive, "xl/workbook.xml", xml => WriteWorkbook(xml, SheetName(title, words)));
            Part(archive, "xl/_rels/workbook.xml.rels", WriteWorkbookRelations);

            var sheet = archive.CreateEntry("xl/worksheets/sheet1.xml", CompressionLevel.Fastest);
            // These write to memory, so they are closed synchronously like the archive.
            using (var stream = sheet.Open())
            using (var xml = Writer(stream))
            {
                StartSheet(xml, table, words);
                for (var index = 0; index < table.Rows.Count; index++)
                {
                    WriteRow(xml, index + 2, table, index, words, styles);
                    if (buffer.Length < DrainBytes) continue;
                    ct.ThrowIfCancellationRequested();
                    await buffer.DrainTo(destination, ct);
                }
                xml.WriteEndElement(); // sheetData
                xml.WriteEndElement(); // worksheet
            }

            // The rows decide which number formats there are.
            Part(archive, "xl/styles.xml", styles.Write);
        }
        await buffer.DrainTo(destination, ct);
        await destination.FlushAsync(ct);
    }

    private static XmlWriter Writer(Stream stream) => XmlWriter.Create(stream, new XmlWriterSettings
    {
        Encoding = new UTF8Encoding(false),
        NewLineHandling = NewLineHandling.None,
        CloseOutput = false,
    });

    private static void Part(ZipArchive archive, string name, Action<XmlWriter> write)
    {
        using var stream = archive.CreateEntry(name, CompressionLevel.Fastest).Open();
        using var xml = Writer(stream);
        write(xml);
    }

    private static void WriteContentTypes(XmlWriter xml)
    {
        xml.WriteStartElement("Types", "http://schemas.openxmlformats.org/package/2006/content-types");
        Element(xml, "Default", ("Extension", "rels"), ("ContentType", "application/vnd.openxmlformats-package.relationships+xml"));
        Element(xml, "Default", ("Extension", "xml"), ("ContentType", "application/xml"));
        Element(xml, "Override", ("PartName", "/xl/workbook.xml"), ("ContentType", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"));
        Element(xml, "Override", ("PartName", "/xl/worksheets/sheet1.xml"), ("ContentType", "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"));
        Element(xml, "Override", ("PartName", "/xl/styles.xml"), ("ContentType", "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"));
        Element(xml, "Override", ("PartName", "/docProps/core.xml"), ("ContentType", "application/vnd.openxmlformats-package.core-properties+xml"));
        xml.WriteEndElement();
    }

    private static void WritePackageRelations(XmlWriter xml)
    {
        xml.WriteStartElement("Relationships", PackageRelations);
        Element(xml, "Relationship", ("Id", "rId1"), ("Type", OfficeRelations + "/officeDocument"), ("Target", "xl/workbook.xml"));
        Element(xml, "Relationship", ("Id", "rId2"), ("Type", "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"), ("Target", "docProps/core.xml"));
        xml.WriteEndElement();
    }

    private static void WriteWorkbookRelations(XmlWriter xml)
    {
        xml.WriteStartElement("Relationships", PackageRelations);
        Element(xml, "Relationship", ("Id", "rId1"), ("Type", OfficeRelations + "/worksheet"), ("Target", "worksheets/sheet1.xml"));
        Element(xml, "Relationship", ("Id", "rId2"), ("Type", OfficeRelations + "/styles"), ("Target", "styles.xml"));
        xml.WriteEndElement();
    }

    private static void WriteProperties(XmlWriter xml, string title, string language)
    {
        const string dublinCore = "http://purl.org/dc/elements/1.1/";
        xml.WriteStartElement("cp", "coreProperties", "http://schemas.openxmlformats.org/package/2006/metadata/core-properties");
        xml.WriteElementString("dc", "title", dublinCore, Printable(title));
        xml.WriteElementString("dc", "language", dublinCore, language);
        xml.WriteEndElement();
    }

    private static void WriteWorkbook(XmlWriter xml, string sheet)
    {
        xml.WriteStartElement("workbook", Main);
        xml.WriteAttributeString("xmlns", "r", null, OfficeRelations);
        xml.WriteStartElement("sheets", Main);
        xml.WriteStartElement("sheet", Main);
        xml.WriteAttributeString("name", sheet);
        xml.WriteAttributeString("sheetId", "1");
        xml.WriteAttributeString("id", OfficeRelations, "rId1");
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement();
    }

    private static void StartSheet(XmlWriter xml, CsvReportTable table, FileLanguage words)
    {
        xml.WriteStartElement("worksheet", Main);
        xml.WriteStartElement("sheetViews", Main);
        xml.WriteStartElement("sheetView", Main);
        xml.WriteAttributeString("tabSelected", "1");
        xml.WriteAttributeString("workbookViewId", "0");
        // The headings stay in view.
        Element(xml, "pane", ("ySplit", "1"), ("topLeftCell", "A2"), ("activePane", "bottomLeft"), ("state", "frozen"));
        xml.WriteEndElement();
        xml.WriteEndElement();

        // Widths stand before the rows, so the first rows speak for the rest.
        var widths = table.Columns.Select(column => column.Label.Length + 2).ToArray();
        for (var index = 0; index < Math.Min(SampledRows, table.Rows.Count); index++)
        {
            var row = table.Rows[index];
            for (var column = 0; column < widths.Length; column++)
                widths[column] = Math.Max(
                    widths[column], DisplayLength(row.GetValueOrDefault(table.Columns[column].Name), words) + 2);
        }
        xml.WriteStartElement("cols", Main);
        for (var column = 0; column < widths.Length; column++)
            Element(xml, "col", ("min", Invariant(column + 1)), ("max", Invariant(column + 1)),
                ("width", Invariant(Math.Clamp(widths[column], 9, 60))), ("customWidth", "1"));
        xml.WriteEndElement();

        xml.WriteStartElement("sheetData", Main);
        xml.WriteStartElement("row", Main);
        xml.WriteAttributeString("r", "1");
        for (var column = 0; column < table.Columns.Count; column++)
            WriteText(xml, Reference(column, 1), table.Columns[column].Label, Styles.Heading);
        xml.WriteEndElement();
    }

    private static void WriteRow(
        XmlWriter xml, int number, CsvReportTable table, int index, FileLanguage words, Styles styles)
    {
        var row = table.Rows[index];
        xml.WriteStartElement("row", Main);
        xml.WriteAttributeString("r", Invariant(number));
        for (var column = 0; column < table.Columns.Count; column++)
        {
            WriteCell(xml, Reference(column, number), row.GetValueOrDefault(table.Columns[column].Name), words, styles);
        }
        xml.WriteEndElement();
    }

    private static void WriteCell(XmlWriter xml, string reference, object? source, FileLanguage words, Styles styles)
    {
        var cell = source as ReportFileCell ?? new ReportFileCell(source, "text", null);
        switch (cell.Value)
        {
            case null:
                return;
            case bool boolean:
                WriteValue(xml, reference, boolean ? "1" : "0", Styles.General, "b");
                return;
        }

        if (Date(cell) is { } date)
        {
            var format = FormatCodes.ExcelDateFormat(cell.Mask);
            WriteValue(xml, reference, (date - Epoch).TotalDays.ToString("R", CultureInfo.InvariantCulture),
                format is not null ? styles.For(format)
                : date.TimeOfDay == TimeSpan.Zero ? Styles.Date
                : Styles.DateAndTime);
            return;
        }

        if (Number(cell) is { } number)
        {
            var format = cell.Type == "number" ? FormatCodes.ExcelNumberFormat(cell.Mask) : null;
            WriteValue(xml, reference, number,
                format is not null ? styles.For(format)
                // Excel writes a long identifier as 7.8E+11 unless its format says otherwise.
                : number.All(character => character is '-' or (>= '0' and <= '9')) ? Styles.Integer
                : Styles.General);
            return;
        }

        WriteText(xml, reference, Text(cell, words), Styles.Text);
    }

    /// <summary>Returns the value as a date that Excel has a number for, on the clock that the value shows.</summary>
    private static DateTime? Date(ReportFileCell cell)
    {
        DateTime? date = cell.Value switch
        {
            DateTime value => value,
            DateTimeOffset value => value.DateTime,
            DateOnly value => value.ToDateTime(TimeOnly.MinValue),
            // SQLite keeps dates as text. Reading it with an offset leaves the written clock as it is.
            string text when cell.Type == "date" && IsoDate().IsMatch(text)
                && DateTimeOffset.TryParse(text, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed)
                => parsed.DateTime,
            _ => null,
        };
        return date >= FirstDate ? date : null;
    }

    /// <summary>Returns the value in the form of a number that Excel keeps without a loss, or null.</summary>
    private static string? Number(ReportFileCell cell)
    {
        switch (cell.Value)
        {
            case double value:
                return double.IsFinite(value) ? value.ToString("R", CultureInfo.InvariantCulture) : null;
            case float value:
                return float.IsFinite(value) ? value.ToString("R", CultureInfo.InvariantCulture) : null;
            case string text when cell.Type == "number"
                && decimal.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed):
                return Exact(parsed);
            case string or char:
                return null;
            default:
                return ColumnModel.GetKind(cell.Value!.GetType()) == ColumnKind.Number
                    ? Exact(Convert.ToDecimal(cell.Value, CultureInfo.InvariantCulture))
                    : null;
        }

        static string? Exact(decimal value)
        {
            var text = value.ToString(CultureInfo.InvariantCulture);
            if (text.Contains('.')) text = text.TrimEnd('0').TrimEnd('.');
            var digits = text.Replace("-", "").Replace(".", "").TrimStart('0');
            return digits.TrimEnd('0').Length <= ExactDigits ? text : null;
        }
    }

    /// <summary>Writes a value that is not a number or a date here the way the HTML file does.</summary>
    private static string Text(ReportFileCell cell, FileLanguage words)
    {
        if (cell.Mask is not null && cell.Type == "number"
            && ColumnModel.GetKind(cell.Value!.GetType()) == ColumnKind.Number
            && cell.Value is not (double or float)
            && FormatCodes.FormatNumber(Convert.ToDecimal(cell.Value, CultureInfo.InvariantCulture), cell.Mask, words.Format) is { } masked)
            return masked;
        return cell.Value is byte[] binary ? Convert.ToBase64String(binary) : words.Text(cell.Value);
    }

    private static int DisplayLength(object? source, FileLanguage words)
    {
        var cell = source as ReportFileCell ?? new ReportFileCell(source, "text", null);
        if (cell.Value is null) return 0;
        if (Date(cell) is { } date)
            return (FormatCodes.FormatDate(date, cell.Mask, words.Format)
                ?? (date.TimeOfDay == TimeSpan.Zero ? "yyyy-mm-dd" : "yyyy-mm-dd hh:mm:ss")).Length;
        if (cell.Value is string text) return text.Split('\n').Max(line => line.Length);
        return Text(cell, words).Length;
    }

    private static void WriteValue(XmlWriter xml, string reference, string value, int style, string? type = null)
    {
        StartCell(xml, reference, style, type);
        xml.WriteElementString("v", Main, value);
        xml.WriteEndElement();
    }

    private static void WriteText(XmlWriter xml, string reference, string text, int style)
    {
        StartCell(xml, reference, style, "inlineStr");
        xml.WriteStartElement("is", Main);
        xml.WriteStartElement("t", Main);
        xml.WriteAttributeString("xml", "space", null, "preserve");
        xml.WriteString(Printable(Shorten(text)));
        xml.WriteEndElement();
        xml.WriteEndElement();
        xml.WriteEndElement();
    }

    private static void StartCell(XmlWriter xml, string reference, int style, string? type)
    {
        xml.WriteStartElement("c", Main);
        xml.WriteAttributeString("r", reference);
        if (style != Styles.General) xml.WriteAttributeString("s", Invariant(style));
        if (type is not null) xml.WriteAttributeString("t", type);
    }

    private static string Shorten(string text)
    {
        if (text.Length <= MaximumCellCharacters) return text;
        var length = MaximumCellCharacters - 1;
        if (char.IsHighSurrogate(text[length - 1])) length--;
        return text[..length] + "…";
    }

    /// <summary>
    /// Returns text that XML can hold. Excel writes a control character as <c>_x0007_</c>, and text that already
    /// reads like that gets its underscore written so. Line ends are line feeds in a cell.
    /// </summary>
    private static string Printable(string text)
    {
        if (!text.AsSpan().ContainsAnyExceptInRange(' ', '~') && !text.Contains("_x", StringComparison.Ordinal)) return text;
        var result = new StringBuilder(text.Length);
        for (var index = 0; index < text.Length; index++)
        {
            var character = text[index];
            if (character == '\r')
            {
                if (index + 1 >= text.Length || text[index + 1] != '\n') result.Append('\n');
            }
            else if (character == '_' && Escape().IsMatch(text.AsSpan(index, Math.Min(7, text.Length - index))))
                result.Append("_x005F_");
            else if (char.IsHighSurrogate(character) && index + 1 < text.Length && char.IsLowSurrogate(text[index + 1]))
                result.Append(character).Append(text[++index]);
            else if (char.IsSurrogate(character) || character >= '\uFFFE')
                result.Append('\uFFFD');
            else if (character < ' ' && character is not ('\n' or '\t'))
                result.Append("_x").Append(((int)character).ToString("X4", CultureInfo.InvariantCulture)).Append('_');
            else
                result.Append(character);
        }
        return result.ToString();
    }

    /// <summary>Makes a sheet name from a title: at most 31 characters, and none of those Excel refuses.</summary>
    private static string SheetName(string title, FileLanguage words)
    {
        var name = new string(title.Select(character =>
            character is '[' or ']' or ':' or '*' or '?' or '/' or '\\' || char.IsControl(character) || char.IsSurrogate(character) || character >= '\uFFFE'
                ? ' ' : character).ToArray());
        name = Spaces().Replace(name, " ").Trim(' ', '\'');
        if (name.Length > 31) name = name[..31].TrimEnd(' ', '\'');
        // Excel keeps the name History for itself.
        return name.Length == 0 || name.Equals("History", StringComparison.OrdinalIgnoreCase) ? words.Sheet : name;
    }

    private static string Reference(int column, int row)
    {
        Span<char> letters = stackalloc char[3];
        var start = letters.Length;
        for (var number = column + 1; number > 0; number = (number - 1) / 26)
            letters[--start] = (char)('A' + (number - 1) % 26);
        return string.Concat(letters[start..], row.ToString(CultureInfo.InvariantCulture));
    }

    private static string Invariant(int value) => value.ToString(CultureInfo.InvariantCulture);

    private static void Element(XmlWriter xml, string name, params (string Name, string Value)[] attributes)
    {
        xml.WriteStartElement(name);
        foreach (var (attribute, value) in attributes) xml.WriteAttributeString(attribute, value);
        xml.WriteEndElement();
    }

    [GeneratedRegex(@"\A\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,7})?)?(?:Z|[+-]\d{2}:\d{2})?)?\z")]
    private static partial Regex IsoDate();

    [GeneratedRegex(@"\A_x[0-9A-Fa-f]{4}_")]
    private static partial Regex Escape();

    [GeneratedRegex(@"\s+")]
    private static partial Regex Spaces();

    /// <summary>The cell formats of the sheet: the fixed ones, then one for each mask that a cell uses.</summary>
    private sealed class Styles
    {
        public const int General = 0;
        public const int Heading = 1;
        public const int Text = 2;
        public const int Integer = 3;
        public const int Date = 4;
        public const int DateAndTime = 5;
        private const int Fixed = 6;
        // Excel's own formats end at 163.
        private const int FirstFormat = 164;

        private readonly List<string> _formats = ["yyyy-mm-dd", "yyyy-mm-dd hh:mm:ss"];
        private readonly Dictionary<string, int> _styles = new(StringComparer.Ordinal);

        public int For(string format)
        {
            if (_styles.TryGetValue(format, out var style)) return style;
            _formats.Add(format);
            return _styles[format] = Fixed + _styles.Count;
        }

        public void Write(XmlWriter xml)
        {
            xml.WriteStartElement("styleSheet", Main);
            xml.WriteStartElement("numFmts", Main);
            xml.WriteAttributeString("count", Invariant(_formats.Count));
            for (var index = 0; index < _formats.Count; index++)
                Element(xml, "numFmt", ("numFmtId", Invariant(FirstFormat + index)), ("formatCode", Printable(_formats[index])));
            xml.WriteEndElement();

            xml.WriteStartElement("fonts", Main);
            xml.WriteAttributeString("count", "2");
            Font(bold: false);
            Font(bold: true);
            xml.WriteEndElement();

            // Excel takes the first two fills for its own use.
            xml.WriteStartElement("fills", Main);
            xml.WriteAttributeString("count", "2");
            foreach (var pattern in new[] { "none", "gray125" })
            {
                xml.WriteStartElement("fill", Main);
                Element(xml, "patternFill", ("patternType", pattern));
                xml.WriteEndElement();
            }
            xml.WriteEndElement();

            xml.WriteStartElement("borders", Main);
            xml.WriteAttributeString("count", "1");
            xml.WriteStartElement("border", Main);
            foreach (var side in new[] { "left", "right", "top", "bottom", "diagonal" }) Element(xml, side);
            xml.WriteEndElement();
            xml.WriteEndElement();

            xml.WriteStartElement("cellStyleXfs", Main);
            xml.WriteAttributeString("count", "1");
            Element(xml, "xf", ("numFmtId", "0"), ("fontId", "0"), ("fillId", "0"), ("borderId", "0"));
            xml.WriteEndElement();

            xml.WriteStartElement("cellXfs", Main);
            xml.WriteAttributeString("count", Invariant(Fixed + _styles.Count));
            Format(0);
            Format(49, font: 1); // heading, as text
            Format(49);          // text
            Format(1);           // 0
            for (var index = 0; index < _formats.Count; index++) Format(FirstFormat + index);
            xml.WriteEndElement();

            xml.WriteStartElement("cellStyles", Main);
            xml.WriteAttributeString("count", "1");
            Element(xml, "cellStyle", ("name", "Normal"), ("xfId", "0"), ("builtinId", "0"));
            xml.WriteEndElement();
            xml.WriteEndElement();

            void Font(bool bold)
            {
                xml.WriteStartElement("font", Main);
                if (bold) Element(xml, "b");
                Element(xml, "sz", ("val", "11"));
                Element(xml, "name", ("val", "Calibri"));
                Element(xml, "family", ("val", "2"));
                xml.WriteEndElement();
            }

            void Format(int number, int font = 0)
                => Element(xml, "xf", ("numFmtId", Invariant(number)), ("fontId", Invariant(font)), ("fillId", "0"), ("borderId", "0"),
                    ("xfId", "0"), ("applyNumberFormat", "1"), ("applyFont", font == 0 ? "0" : "1"));
        }
    }

    /// <summary>Takes synchronous writes and hands them on asynchronously.</summary>
    private sealed class DrainStream : Stream
    {
        private readonly MemoryStream _pending = new();

        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        /// <summary>Gets the number of bytes that wait to be handed on.</summary>
        public override long Length => _pending.Length;
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }

        public async Task DrainTo(Stream destination, CancellationToken ct)
        {
            await destination.WriteAsync(_pending.GetBuffer().AsMemory(0, (int)_pending.Length), ct);
            _pending.SetLength(0);
        }

        public override void Write(byte[] buffer, int offset, int count) => _pending.Write(buffer, offset, count);
        public override void Write(ReadOnlySpan<byte> buffer) => _pending.Write(buffer);
        public override void Flush() { }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();

        protected override void Dispose(bool disposing)
        {
            if (disposing) _pending.Dispose();
            base.Dispose(disposing);
        }
    }
}

/// <summary>Reports that a result has more rows or columns than an Excel sheet holds.</summary>
public sealed class XlsxReportLimitException()
    : Exception("This report has more rows or columns than an Excel sheet holds. Narrow the filters and try again.");
