using System.Globalization;
using System.IO.Compression;
using System.Xml.Linq;
using InteractiveReport.Client.FileDownload;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Formatting;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using static InteractiveReport.Core.Tests.TestFixtures;

namespace InteractiveReport.Core.Tests;

/// <summary>
/// The workbook is read back with a zip and an XML reader, so each test states what a cell is, and not how the
/// writer spells it.
/// </summary>
public sealed class XlsxReportPresentationTests(SqliteE2EFixture database) : IClassFixture<SqliteE2EFixture>
{
    private static readonly XNamespace Main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

    /// <summary>One cell: <c>n</c> for a number, <c>b</c> for a boolean, <c>text</c> for a string, and its number format.</summary>
    private sealed record Cell(string Type, string Value, string Format);

    private sealed record Workbook(string Sheet, string Title, string Language, IReadOnlyDictionary<string, Cell> Cells, XElement Worksheet);

    private static async Task<Workbook> Write(ReportResult result, string title = "Orders", string? culture = null)
    {
        using var file = new MemoryStream();
        await XlsxReportPresentation.WriteToAsync(
            new AsyncOnlyStream(file), title, result,
            culture is null ? null : CultureInfo.GetCultureInfo(culture),
            TestContext.Current.CancellationToken);
        file.Position = 0;
        using var archive = new ZipArchive(file, ZipArchiveMode.Read);
        XElement Part(string name)
        {
            using var stream = archive.GetEntry(name)!.Open();
            return XDocument.Load(stream, LoadOptions.PreserveWhitespace).Root!;
        }

        // Every part that a relation or a content type names is there.
        foreach (var part in Part("[Content_Types].xml").Elements().Select(e => (string?)e.Attribute("PartName")).OfType<string>())
            Assert.NotNull(archive.GetEntry(part.TrimStart('/')));
        var workbook = Part("xl/workbook.xml");
        var styles = Part("xl/styles.xml");
        var formats = styles.Element(Main + "numFmts")!.Elements()
            .ToDictionary(e => (int)e.Attribute("numFmtId")!, e => (string)e.Attribute("formatCode")!);
        formats[0] = "General";
        formats[1] = "0";
        formats[49] = "@";
        var cellFormats = styles.Element(Main + "cellXfs")!.Elements().Select(e => formats[(int)e.Attribute("numFmtId")!]).ToArray();
        var sheet = Part("xl/worksheets/sheet1.xml");
        var cells = sheet.Element(Main + "sheetData")!.Elements().Elements().ToDictionary(
            e => (string)e.Attribute("r")!,
            e => new Cell(
                (string?)e.Attribute("t") is "inlineStr" ? "text" : (string?)e.Attribute("t") ?? "n",
                e.Element(Main + "v")?.Value ?? e.Element(Main + "is")!.Element(Main + "t")!.Value,
                cellFormats[(int?)e.Attribute("s") ?? 0]));
        var properties = Part("docProps/core.xml").Elements().ToDictionary(e => e.Name.LocalName, e => e.Value);
        return new(
            (string)workbook.Descendants(Main + "sheet").Single().Attribute("name")!,
            properties["title"], properties["language"], cells, sheet);
    }

    private static ReportResult Result(string type, string? mask, params object?[] values) => new()
    {
        Columns = [new("V", "Value", type, false)], AvailableColumns = [], Page = new(), TotalRows = values.Length, Ignored = [],
        Rows = values.Select(value => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?> { ["V"] = value }).ToList(),
        Document = mask is null ? null : new ReportState
        {
            ActiveTable = "base",
            Tables = new() { ["base"] = new() { From = "definition", Composables = [new() { Kind = "formats", Formats = new() { ["V"] = new() { Mask = mask } } }] } },
        },
    };

    private static async Task<Cell> Single(string type, object? value, string? mask = null, string? culture = null)
        => (await Write(Result(type, mask, value), culture: culture)).Cells["A2"];

    [Fact]
    public async Task Text_stays_text_whatever_it_looks_like()
    {
        string[] texts = ["0123456789", "+1 780 555-1234", "=1+1", "@SUM(A1)", "-5", "1E5", "2026-12-31", "TRUE", " padded ", "a\nb", "é œ 😀 <&>\""];
        var book = await Write(Result("text", null, [.. texts]));
        for (var index = 0; index < texts.Length; index++)
            Assert.Equal(new Cell("text", texts[index], "@"), book.Cells[$"A{index + 2}"]);
        Assert.Empty(book.Worksheet.Descendants(Main + "f"));
        Assert.Equal(new Cell("text", "Value", "@"), book.Cells["A1"]);
    }

    [Theory]
    [InlineData("text\r\nline\rend", "text\nline\nend")]
    [InlineData("bell\u0007", "bell_x0007_")]
    [InlineData("_x0041_ _x", "_x005F_x0041_ _x")]
    public async Task Characters_that_a_workbook_cannot_hold_are_written_as_Excel_writes_them(string value, string expected)
        => Assert.Equal(expected, (await Single("text", value)).Value);

    [Fact]
    public async Task Half_a_surrogate_pair_is_replaced()
        => Assert.Equal("half \uFFFD", (await Single("text", "half \uD83D")).Value);

    [Fact]
    public async Task Text_longer_than_a_cell_is_cut_and_says_so()
    {
        Assert.Equal(new string('a', 32_767), (await Single("text", new string('a', 32_767))).Value);
        var cut = (await Single("text", new string('a', 32_765) + "😀 more")).Value;
        Assert.Equal(new string('a', 32_765) + "…", cut);
    }

    [Fact]
    public async Task Numbers_are_numbers_as_long_as_Excel_keeps_them_whole()
    {
        Assert.Equal(new Cell("n", "42", "0"), await Single("number", 42L));
        Assert.Equal(new Cell("n", "-1234.5", "General"), await Single("number", -1234.5m));
        Assert.Equal(new Cell("n", "1.5", "General"), await Single("number", 1.5000000000000000000m));
        Assert.Equal(new Cell("n", "0.1", "General"), await Single("number", 0.1d));
        Assert.Equal(new Cell("n", "0.1", "General"), await Single("number", 0.1f));
        Assert.Equal(new Cell("n", "123456789012345", "0"), await Single("number", 123456789012345L));
        // Trailing zeros are not digits that Excel could lose.
        Assert.Equal(new Cell("n", "5000000000000000000", "0"), await Single("number", 5000000000000000000L));
        Assert.Equal(new Cell("text", "1234567890123456", "@"), await Single("number", 1234567890123456L));
        Assert.Equal(new Cell("text", "0.1234567890123456", "@"), await Single("number", 0.1234567890123456m));
        Assert.Equal("text", (await Single("number", double.NaN)).Type);
        // A SQLite column declared as a number may hold its digits as text, and one without a type holds numbers.
        Assert.Equal(new Cell("n", "12.5", "General"), await Single("number", "12.5"));
        Assert.Equal(new Cell("text", "n/a", "@"), await Single("number", "n/a"));
        Assert.Equal(new Cell("n", "7.25", "General"), await Single("text", 7.25d));
    }

    [Fact]
    public async Task Dates_are_numbers_with_a_date_format()
    {
        Assert.Equal(new Cell("n", "46387", "yyyy-mm-dd"), await Single("date", new DateOnly(2026, 12, 31)));
        Assert.Equal(new Cell("n", "46387", "yyyy-mm-dd"), await Single("date", new DateTime(2026, 12, 31)));
        Assert.Equal(new Cell("n", "46387.75", "yyyy-mm-dd hh:mm:ss"), await Single("date", new DateTime(2026, 12, 31, 18, 0, 0)));
        // The clock in the value is the clock in the cell, whatever the zone of the server.
        Assert.Equal("46387.75", (await Single("date", new DateTimeOffset(2026, 12, 31, 18, 0, 0, TimeSpan.FromHours(-7)))).Value);
        Assert.Equal("46387.75", (await Single("date", "2026-12-31T18:00:00Z")).Value);
        Assert.Equal("46387.75", (await Single("date", "2026-12-31 18:00:00-07:00")).Value);
        Assert.Equal(new Cell("n", "46387", "yyyy-mm-dd"), await Single("date", "2026-12-31"));
        Assert.Equal(new Cell("text", "soon", "@"), await Single("date", "soon"));
        Assert.Equal(new Cell("text", "1899-12-31", "@"), await Single("date", new DateOnly(1899, 12, 31)));
        // The same text in a text column is text.
        Assert.Equal("text", (await Single("text", "2026-12-31")).Type);
        Assert.Equal(new Cell("b", "1", "General"), await Single("bool", true));
    }

    [Fact]
    public async Task Masks_become_number_formats()
    {
        Assert.Equal(new Cell("n", "1234.5", "$#,##0.00"), await Single("number", 1234.5m, "$#,##0.00"));
        Assert.Equal(new Cell("n", "46387", "mmmm d\\, yyyy"), await Single("date", new DateOnly(2026, 12, 31), "mmmm d, yyyy"));
        // A mask for the other type, and one that nothing understands, leave the plain format.
        Assert.Equal("yyyy-mm-dd", (await Single("date", new DateOnly(2026, 12, 31), "#,##0")).Format);
        Assert.Equal("0", (await Single("number", 5L, "nonsense")).Format);
        // A number that Excel would round keeps its digits and its mask, as text in the file's language.
        Assert.Equal(new Cell("text", "12\u00A0345\u00A0678\u00A0901\u00A0234\u00A0567,0", "@"), await Single("number", 12345678901234567m, "#,##0.0", "fr-CA"));
    }

    [Theory]
    [InlineData("#,##0.00;(#,##0.00)", "#,##0.00;(#,##0.00)")]
    [InlineData("0.0%", "0.0%")]
    [InlineData("#,##0.00\"%\"", "#,##0.00\"%\"")]
    [InlineData("#,##0,", "#,##0,")]
    [InlineData("€#,##0.00", "\"€\"#,##0.00")]
    [InlineData("0 €\u00A0😀", "0 \"€\u00A0😀\"")]
    [InlineData("[Red]0;[Blue]-0", "[Red]0;[Blue]-0")]
    [InlineData("[$€-407]0", "[$€-407]0")]
    // Excel refuses an unknown color and a digit or sign that stands for itself without a mark.
    [InlineData("[Pink]0", "0")]
    [InlineData("0 / 9", "0 \\/ \\9")]
    [InlineData("0;\\-0;\"none\"", "0;\\-0;\"none\"")]
    [InlineData("", null)]
    [InlineData("abc", null)]
    public void Number_masks_are_written_in_Excels_own_notation(string mask, string? expected)
        => Assert.Equal(expected, FormatCodes.ExcelNumberFormat(mask));

    [Theory]
    [InlineData("yyyy-mm-dd hh:mm:ss", "yyyy-mm-dd hh:mm:ss")]
    [InlineData("m/d/yy;@", "m\\/d\\/yy")]
    [InlineData("h:mm am/pm", "h:mm AM/PM")]
    [InlineData("[$-409]dddd \"at\" h A/P", "dddd \\a\\t h A/P")]
    [InlineData("#,##0", null)]
    public void Date_masks_are_written_in_Excels_own_notation(string mask, string? expected)
        => Assert.Equal(expected, FormatCodes.ExcelDateFormat(mask));

    [Theory]
    [InlineData("Orders", null, "Orders", "en")]
    [InlineData("Congés: 2026/2027 [brouillon] du personnel civil", "fr-CA", "Congés 2026 2027 brouillon du p", "fr-CA")]
    [InlineData("'?'", "fr", "Rapport", "fr-CA")]
    [InlineData("history", null, "Report", "en")]
    public async Task The_sheet_is_named_after_the_report(string title, string? culture, string sheet, string language)
    {
        var book = await Write(Result("text", null, "x"), title, culture);
        Assert.Equal((sheet, title, language), (book.Sheet, book.Title, book.Language));
        Assert.True(book.Sheet.Length <= 31);
    }

    [Fact]
    public async Task A_report_is_written_with_its_labels_renderers_totals_and_hidden_columns()
    {
        var pivot = Pivot(["CUSTOMER"], ["STATUS"], [new MetricRule { Id = "ir1", Col = "AMOUNT", Fn = AggregateFn.Sum }], totals: true);
        var definition = new ReportDefinition
        {
            Name = "orders", Connection = "E2E", Dialect = ReportDialect.Sqlite,
            Sql = "SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES, '/orders/' || ORDER_ID AS LINK FROM ORDERS",
        };
        var executor = new ReportExecutor(database, new SchemaCache());
        var token = TestContext.Current.CancellationToken;
        var totals = await Write(
            await executor.Query(definition, Doc(tail: [pivot]), new Dictionary<string, object?>(), token), culture: "fr-CA");
        var last = totals.Cells.Keys.Max(key => int.Parse(key.TrimStart([.. Enumerable.Range('A', 26).Select(c => (char)c)]), CultureInfo.InvariantCulture));
        Assert.Equal("Somme\u00A0:", totals.Cells[$"A{last}"].Value);
        Assert.Equal("n", totals.Cells[$"B{last}"].Type);

        var plain = await Write(await executor.Query(definition, Doc(source: new StageLayer
        {
            Filters = [Filter("ORDER_ID = 2")],
            Columns = ["AMOUNT", "CUSTOMER", "NOTES"],
            Labels = new() { ["AMOUNT"] = "Montant" },
            Formats = new() { ["CUSTOMER"] = new ColumnFormat { DisplayAs = "link", UrlColumn = "LINK", TextColumn = "ORDER_ID" } },
        }), new Dictionary<string, object?>(), token));
        Assert.Equal(["A1", "B1", "C1", "A2", "B2"], plain.Cells.Keys);
        Assert.Equal("Montant", plain.Cells["A1"].Value);
        Assert.Equal(new Cell("n", "7500", "0"), plain.Cells["A2"]);
        // A link is its text, and here that text is a number. The empty note has no cell.
        Assert.Equal(new Cell("n", "2", "0"), plain.Cells["B2"]);
        Assert.Equal("frozen", (string?)plain.Worksheet.Descendants(Main + "pane").Single().Attribute("state"));
    }

    [Fact]
    public async Task A_long_report_reaches_the_reader_before_it_is_complete()
    {
        var result = Result("text", null, [.. Enumerable.Range(0, 40_000).Select(index => (object)$"row {index} {Guid.NewGuid()}")]);
        using var file = new MemoryStream();
        var stream = new AsyncOnlyStream(file);
        await XlsxReportPresentation.WriteToAsync(stream, "Long", result, ct: TestContext.Current.CancellationToken);
        Assert.True(stream.Writes > 5);
        Assert.True(stream.Largest < 200_000);

        using var canceled = new CancellationTokenSource();
        await canceled.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(
            () => XlsxReportPresentation.WriteToAsync(new AsyncOnlyStream(new MemoryStream()), "Long", result, ct: canceled.Token));
    }

    [Fact]
    public async Task A_report_beyond_the_sheet_is_refused_before_anything_is_written()
    {
        var row = new Dictionary<string, object?> { ["V"] = 1L };
        var result = new ReportResult
        {
            Columns = [new("V", "Value", "number", false)], AvailableColumns = [], Page = new(), TotalRows = 0, Ignored = [],
            Rows = new Repeated(row, XlsxReportPresentation.MaximumRows),
        };
        Assert.Throws<XlsxReportLimitException>(() => XlsxReportPresentation.EnsureFits(result));
        using var file = new MemoryStream();
        await Assert.ThrowsAsync<XlsxReportLimitException>(
            () => XlsxReportPresentation.WriteToAsync(file, "Big", result, ct: TestContext.Current.CancellationToken));
        Assert.Equal(0, file.Length);
        var full = new ReportResult
        {
            Columns = result.Columns, AvailableColumns = [], Page = new(), TotalRows = 0, Ignored = [],
            Rows = new Repeated(row, XlsxReportPresentation.MaximumRows - 1),
        };
        XlsxReportPresentation.EnsureFits(full);
    }

    private sealed class Repeated(IReadOnlyDictionary<string, object?> row, int count) : IReadOnlyList<IReadOnlyDictionary<string, object?>>
    {
        public int Count => count;
        public IReadOnlyDictionary<string, object?> this[int index] => row;
        public IEnumerator<IReadOnlyDictionary<string, object?>> GetEnumerator() => Enumerable.Repeat(row, count).GetEnumerator();
        System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
    }

    /// <summary>A response stream: it refuses synchronous writes, as Kestrel does.</summary>
    private sealed class AsyncOnlyStream(MemoryStream inner) : Stream
    {
        public int Writes { get; private set; }
        public int Largest { get; private set; }
        public override bool CanRead => false;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() => throw new InvalidOperationException("Synchronous operations are disallowed.");
        public override Task FlushAsync(CancellationToken cancellationToken) => Task.CompletedTask;
        public override void Write(byte[] buffer, int offset, int count) => throw new InvalidOperationException("Synchronous operations are disallowed.");
        public override Task WriteAsync(byte[] buffer, int offset, int count, CancellationToken cancellationToken)
            => WriteAsync(buffer.AsMemory(offset, count), cancellationToken).AsTask();
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            Writes++;
            Largest = Math.Max(Largest, buffer.Length);
            return inner.WriteAsync(buffer, cancellationToken);
        }
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
    }
}
