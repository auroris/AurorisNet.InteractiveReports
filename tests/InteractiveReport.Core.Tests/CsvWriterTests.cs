using System.Text;
using InteractiveReport.Client.FileDownload;
using InteractiveReport.Core.Model;

namespace InteractiveReport.Core.Tests;

public class CsvWriterTests
{
    private static readonly IReadOnlyList<ColumnInfo> Columns =
    [
        new("NAME", "Customer Name", "text", false),
        new("AMOUNT", "Amount", "number", false),
    ];

    private static string WriteString(params IReadOnlyDictionary<string, object?>[] rows)
    {
        var bytes = CsvWriter.Write(Columns, rows);
        Assert.Equal(Encoding.UTF8.GetPreamble(), bytes.Take(3).ToArray());   // BOM for Excel
        return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
    }

    private static Dictionary<string, object?> Row(object? name, object? amount)
        => new() { ["NAME"] = name, ["AMOUNT"] = amount };

    [Fact]
    public void Headers_are_labels_rows_crlf_terminated()
    {
        var csv = WriteString(Row("Acme", 12.5m));

        Assert.Equal("Customer Name,Amount\r\nAcme,12.5\r\n", csv);
    }

    [Fact]
    public void Fields_with_commas_quotes_and_newlines_are_quoted_and_escaped()
    {
        var csv = WriteString(Row("Acme, \"The\" Corp\nLine2", 1m));

        Assert.Contains("\"Acme, \"\"The\"\" Corp\nLine2\",1", csv);
    }

    [Fact]
    public void Nulls_are_empty_and_dates_are_sortable_invariant()
    {
        var csv = WriteString(Row(null, new DateTime(2026, 8, 5, 14, 30, 0)));

        Assert.Contains(",2026-08-05 14:30:00\r\n", csv);
        Assert.StartsWith("Customer Name,Amount\r\n,", csv[..csv.IndexOf('2')] + "2");
    }

    [Fact]
    public void An_event_and_its_exclusive_cutoff_remain_distinct_down_to_a_tick()
    {
        var at = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc);
        var offset = new DateTimeOffset(at).ToOffset(TimeSpan.FromHours(-7));
        var csv = WriteString(Row(at, at.AddMilliseconds(1)), Row(offset, offset.AddTicks(1)));

        Assert.Contains("2026-12-01 00:00:00,2026-12-01 00:00:00.001\r\n", csv);
        Assert.Contains("2026-11-30 17:00:00 -07:00,2026-11-30 17:00:00.0000001 -07:00\r\n", csv);
    }

    [Fact]
    public void Decimal_formatting_is_invariant_culture()
    {
        var csv = WriteString(Row("x", 1234.56m));

        Assert.Contains("x,1234.56", csv);
        Assert.DoesNotContain("1234,56", csv);
    }

    [Fact]
    public void Formula_triggering_text_cells_get_the_apostrophe_guard_by_default()
    {
        // RFC 4180 quoting does not stop Excel from evaluating these; the leading
        // apostrophe (Excel's text marker) does.
        var csv = WriteString(
            Row("=SUM(A1:A9)", 1m),
            Row("+curse", 2m),
            Row("-minus", 3m),
            Row("@at", 4m),
            Row("\ttabbed", 5m),
            Row("\rreturned", 6m),
            Row("\n=1+1", 7m));

        Assert.Contains("'=SUM(A1:A9),1", csv);
        Assert.Contains("'+curse,2", csv);
        Assert.Contains("'-minus,3", csv);
        Assert.Contains("'@at,4", csv);
        Assert.Contains("'\ttabbed,5", csv);
        Assert.Contains("\"'\rreturned\",6", csv);   // CR still forces RFC 4180 quoting
        Assert.Contains("\"'\n=1+1\",7", csv);        // LF is guarded and RFC 4180 quoted
    }

    [Fact]
    public void Non_text_values_keep_full_fidelity_under_the_safe_policy()
    {
        var csv = WriteString(Row("x", -1234.5m));

        Assert.Contains("x,-1234.5", csv);
        Assert.DoesNotContain("'-1234.5", csv);
    }

    [Fact]
    public void Rendered_numbers_and_dates_keep_their_leading_sign_without_the_guard()
    {
        // The presentation layer renders masks to text; a rendered negative still is not user text.
        var csv = WriteString(
            Row("x", new CsvFormattedValue("-$1,234.50")),
            Row("y", new CsvFormattedValue("-12.5%")));

        Assert.Contains("x,\"-$1,234.50\"\r\n", csv);
        Assert.Contains("y,-12.5%\r\n", csv);
        Assert.DoesNotContain("'-", csv);
    }

    [Fact]
    public void Offset_dates_day_dates_and_binary_values_have_stable_invariant_forms()
    {
        var csv = WriteString(
            Row("x", new DateTimeOffset(2026, 8, 5, 14, 30, 0, TimeSpan.FromHours(-6))),
            Row("y", new DateOnly(2026, 8, 5)),
            Row("z", new byte[] { 1, 2, 3 }));

        Assert.Contains("x,2026-08-05 14:30:00 -06:00\r\n", csv);
        Assert.Contains("y,2026-08-05\r\n", csv);
        Assert.Contains("z,AQID\r\n", csv);
        Assert.DoesNotContain("System.Byte[]", csv);
    }

    [Fact]
    public async Task A_record_wider_than_the_streaming_chunk_is_written_intact()
    {
        // The writer flushes in fixed-size slices; one cell can be far wider than a slice (a CLOB
        // notes column), and three-byte characters make the byte form wider still.
        var wide = new string('é', 70_000) + "|" + new string('中', 40_000);
        using var destination = new MemoryStream();

        await CsvWriter.WriteToAsync(destination, Columns, [Row(wide, 1m), Row("after", 2m)], ct: TestContext.Current.CancellationToken);

        var csv = Encoding.UTF8.GetString(destination.ToArray(), 3, (int)destination.Length - 3);
        Assert.Equal("Customer Name,Amount\r\n" + wide + ",1\r\nafter,2\r\n", csv);
    }

    [Theory]
    [InlineData("")]
    [InlineData("a")]
    public async Task A_surrogate_pair_split_across_a_streaming_slice_is_written_intact(string lead)
    {
        // Every character of the cell is a surrogate pair, so with one of the two leads a slice
        // boundary falls between the halves of a pair whatever the slice size is. An encoder that
        // did not carry the first half over would write two replacement characters instead.
        var cell = lead + string.Concat(Enumerable.Repeat("\U0001F600", 20_000));
        using var destination = new MemoryStream();

        await CsvWriter.WriteToAsync(destination, Columns, [Row(cell, 1m)], ct: TestContext.Current.CancellationToken);

        var strict = new UTF8Encoding(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
        var csv = strict.GetString(destination.ToArray(), 3, (int)destination.Length - 3);
        Assert.Equal("Customer Name,Amount\r\n" + cell + ",1\r\n", csv);
    }

    [Fact]
    public void Dangerous_header_labels_are_guarded_too()
    {
        var columns = new List<ColumnInfo> { new("A", "=EvilLabel", "text", false) };

        var bytes = CsvWriter.Write(columns, []);
        var csv = Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);

        Assert.StartsWith("'=EvilLabel\r\n", csv);
    }

    [Fact]
    public void Masked_output_keeps_only_a_negative_sign_exempt_from_the_formula_guard()
    {
        // A format mask is document-authored: a literal prefix in it reaches the rendered text of
        // a typed value, so only the renderer's own minus sign escapes the guard.
        var csv = WriteString(
            Row("x", new CsvFormattedValue("=cmd|' /C calc'!A07")),
            Row("y", new CsvFormattedValue("+1")),
            Row("z", new CsvFormattedValue("-$1,234.50")),
            Row("w", new CsvFormattedValue("(1,234.50)")));

        Assert.Contains("x,'=cmd|' /C calc'!A07\r\n", csv);
        Assert.Contains("y,'+1\r\n", csv);
        Assert.Contains("z,\"-$1,234.50\"\r\n", csv);
        Assert.Contains("w,\"(1,234.50)\"\r\n", csv);
    }

    [Theory]
    [InlineData("-0+1+1", "'-0+1+1")]
    [InlineData("-(0)+SUM(A1:A2)", "'-(0)+SUM(A1:A2)")]
    [InlineData("\n=1+1", "\"'\n=1+1\"")]
    [InlineData("-0-1", "'-0-1")]
    [InlineData("-0*2", "'-0*2")]
    [InlineData("-0/2", "'-0/2")]
    [InlineData("-1E5", "'-1E5")]
    [InlineData("-A1", "'-A1")]
    [InlineData("-0=1", "'-0=1")]
    [InlineData("-0@A1", "'-0@A1")]
    [InlineData("-cmd|' /C calc'!A0", "'-cmd|' /C calc'!A0")]
    [InlineData("-0;1", "'-0;1")]
    [InlineData("-$", "'-$")]
    [InlineData("-", "'-")]
    [InlineData("-()", "'-()")]
    public void Masked_formula_bypass_payloads_get_the_apostrophe_guard(string maskedText, string expectedField)
    {
        var csv = WriteString(Row("row", new CsvFormattedValue(maskedText)));

        Assert.Equal($"Customer Name,Amount\r\nrow,{expectedField}\r\n", csv);
    }

    [Theory]
    [InlineData("-$1,234.50", "\"-$1,234.50\"")]
    [InlineData("-12.5%", "-12.5%")]
    [InlineData("- 42.00", "- 42.00")]
    [InlineData("-\u00A042,00 €", "\"-\u00A042,00 €\"")]
    [InlineData("-\u202F1'234.50", "-\u202F1'234.50")]
    [InlineData("-(1,234.50)", "\"-(1,234.50)\"")]
    [InlineData("-£1_000.00", "-£1_000.00")]
    public void Legitimate_formatted_negative_numbers_remain_unprefixed(string maskedText, string expectedField)
    {
        var csv = WriteString(Row("row", new CsvFormattedValue(maskedText)));

        Assert.Equal($"Customer Name,Amount\r\nrow,{expectedField}\r\n", csv);
    }

    [Fact]
    public void Report_presentation_masks_neutralize_formula_payloads_and_preserve_negative_numbers()
    {
        var columns = new[]
        {
            new ColumnInfo("INJECT_ADD", "InjectAdd", "number", false),
            new ColumnInfo("INJECT_SUM", "InjectSum", "number", false),
            new ColumnInfo("INJECT_LF", "InjectLf", "number", false),
            new ColumnInfo("CURRENCY", "Currency", "number", false),
            new ColumnInfo("PERCENT", "Percent", "number", false),
            new ColumnInfo("SPACED", "Spaced", "number", false),
        };
        var result = new ReportResult
        {
            ConfiguredLabels = new Dictionary<string, string>(),
            AvailableColumns = columns,
            Columns = columns,
            Rows =
            [
                new Dictionary<string, object?>
                {
                    ["INJECT_ADD"] = 0m,
                    ["INJECT_SUM"] = 0m,
                    ["INJECT_LF"] = 0m,
                    ["CURRENCY"] = -1234.5m,
                    ["PERCENT"] = -0.125m,
                    ["SPACED"] = -42m,
                },
            ],
            Page = new PageRequest { Index = 1, Size = 0 },
            TotalRows = 1,
            Ignored = [],
            Document = new ReportState
            {
                ActiveTable = "source",
                Tables = new Dictionary<string, ReportTable>
                {
                    ["source"] = new()
                    {
                        From = "definition",
                        Schema = columns.ToList(),
                        Composables =
                        [
                            new TableComposable
                            {
                                Kind = "formats",
                                Formats = new Dictionary<string, ColumnFormat>
                                {
                                    ["INJECT_ADD"] = new() { Mask = "-0\"+1+1\"" },
                                    ["INJECT_SUM"] = new() { Mask = "-(0)+\"SUM(A1:A2)\"" },
                                    ["INJECT_LF"] = new() { Mask = "\"\n=1+1\"0" },
                                    ["CURRENCY"] = new() { Mask = "$#,##0.00" },
                                    ["PERCENT"] = new() { Mask = "0.0%" },
                                    ["SPACED"] = new() { Mask = " 0.00" },
                                },
                            },
                        ],
                    },
                },
            },
        };

        var table = CsvReportPresentation.Render(result);
        var bytes = CsvWriter.Write(table.Columns, table.Rows);
        var csv = Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);

        Assert.Equal(
            "InjectAdd,InjectSum,InjectLf,Currency,Percent,Spaced\r\n"
            + "'-0+1+1,'-(0)+SUM(A1:A2),\"'\n=1+10\",\"-$1,234.50\",-12.5%,- 42.00\r\n",
            csv);
    }

    [Theory]
    [InlineData(1.005, "0.00", "1.01")]
    [InlineData(1.005f, "0.00", "1.01")]
    [InlineData(0.1, "0.0####################", "0.1")]
    [InlineData(0.1f, "0.0####################", "0.1")]
    [InlineData(0.1 + 0.2, "0.0####################", "0.3")]
    public void Report_presentation_reads_a_floating_point_number_as_it_was_written(object stored, string mask, string expected)
    {
        ColumnInfo[] columns = [new("RATE", "Rate", "number", false)];
        var table = CsvReportPresentation.Render(new ReportResult
        {
            ConfiguredLabels = new Dictionary<string, string>(),
            AvailableColumns = columns,
            Columns = columns,
            Rows = [new Dictionary<string, object?> { ["RATE"] = stored }],
            Page = new PageRequest { Index = 1, Size = 0 },
            TotalRows = 1,
            Ignored = [],
            Document = new ReportState
            {
                ActiveTable = "source",
                Tables = new Dictionary<string, ReportTable>
                {
                    ["source"] = new()
                    {
                        From = "definition",
                        Schema = columns.ToList(),
                        Composables =
                        [
                            new TableComposable
                            {
                                Kind = "formats",
                                Formats = new Dictionary<string, ColumnFormat> { ["RATE"] = new() { Mask = mask } },
                            },
                        ],
                    },
                },
            },
        });
        var bytes = CsvWriter.Write(table.Columns, table.Rows);

        Assert.Equal($"Rate\r\n{expected}\r\n", Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3));
    }

    [Fact]
    public void Verbatim_policy_emits_text_exactly_as_stored()
    {
        var bytes = CsvWriter.Write(Columns, [Row("=SUM(A1)", 1m)], CsvCellPolicy.Verbatim);
        var csv = Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);

        Assert.Contains("=SUM(A1),1", csv);
        Assert.DoesNotContain("'=SUM(A1)", csv);
    }

    [Fact]
    public void Report_presentation_emits_labels_masks_link_text_and_image_urls_without_browser_markup()
    {
        var available = new[]
        {
            new ColumnInfo("CUSTOMER", "Customer", "text", false),
            new ColumnInfo("AMOUNT", "Amount", "number", false),
            new ColumnInfo("PHOTO", "Photo", "text", false),
            new ColumnInfo("LINK_TEXT", "Link Text", "text", false),
            new ColumnInfo("LINK_URL", "Link Url", "text", false),
            new ColumnInfo("IMAGE_URL", "Image Url", "text", false),
        };
        var result = new ReportResult
        {
            ConfiguredLabels = new Dictionary<string, string> { ["CUSTOMER"] = "Configured customer" },
            AvailableColumns = available,
            Columns = available.Take(3).ToArray(),
            Rows =
            [
                new Dictionary<string, object?>
                {
                    ["CUSTOMER"] = "ignored customer value",
                    ["AMOUNT"] = 1234.5m,
                    ["PHOTO"] = "ignored photo value",
                    ["LINK_TEXT"] = "Acme",
                    ["LINK_URL"] = "/customers/acme",
                    ["IMAGE_URL"] = "/images/acme.png",
                },
            ],
            Page = new PageRequest { Index = 1, Size = 0 },
            TotalRows = 1,
            Ignored = [],
            Document = new ReportState
            {
                ActiveTable = "source",
                Tables = new Dictionary<string, ReportTable>
                {
                    ["source"] = new()
                    {
                        From = "definition",
                        Schema = available.ToList(),
                        Composables =
                        [
                            new TableComposable
                            {
                                Kind = "labels",
                                Labels = new Dictionary<string, string>
                                {
                                    ["CUSTOMER"] = "Client",
                                    ["AMOUNT"] = "Revenue",
                                    ["PHOTO"] = "Portrait",
                                },
                            },
                            new TableComposable
                            {
                                Kind = "formats",
                                Formats = new Dictionary<string, ColumnFormat>
                                {
                                    ["CUSTOMER"] = new()
                                    {
                                        DisplayAs = "link",
                                        TextColumn = "LINK_TEXT",
                                        UrlColumn = "LINK_URL",
                                    },
                                    ["AMOUNT"] = new() { Mask = "$#,##0.00" },
                                    ["PHOTO"] = new()
                                    {
                                        DisplayAs = "image",
                                        UrlColumn = "IMAGE_URL",
                                    },
                                },
                            },
                        ],
                    },
                },
            },
        };

        var table = CsvReportPresentation.Render(result);
        var bytes = CsvWriter.Write(table.Columns, table.Rows);
        var csv = Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);

        Assert.Equal(
            "Client,Revenue,Portrait\r\nAcme,\"$1,234.50\",/images/acme.png\r\n",
            csv);
        Assert.DoesNotContain("<a", csv, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("<img", csv, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("LINK_URL", csv, StringComparison.Ordinal);
        Assert.DoesNotContain("IMAGE_URL", csv, StringComparison.Ordinal);
    }
}
