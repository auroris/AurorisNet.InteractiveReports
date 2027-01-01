using System.Globalization;
using InteractiveReport.Client.FileDownload;
using InteractiveReport.Core.Model;

namespace InteractiveReport.Core.Tests;

public sealed class HtmlReportPresentationTests
{
    [Fact]
    public void Html_escapes_values_and_renders_breaks_and_whole_set_totals()
    {
        var result = new ReportResult {
            Columns = [new("TEAM", "Team", "text", false), new("VALUE", "Value", "number", false)],
            AvailableColumns = [], Page = new() { Size = 25 }, TotalRows = 1, Ignored = [],
            Rows = [new Dictionary<string, object?> { ["TEAM"] = "<script>alert(1)</script>", ["VALUE"] = 12 }],
            Aggregates = new Dictionary<string, IReadOnlyDictionary<string, object?>> { ["VALUE"] = new Dictionary<string, object?> { ["sum"] = 12 } },
            BreakTotals = [new(new Dictionary<string, object?> { ["TEAM"] = "<script>alert(1)</script>" }, 1,
                new Dictionary<string, IReadOnlyDictionary<string, object?>> { ["VALUE"] = new Dictionary<string, object?> { ["sum"] = 12 } })],
            Document = new ReportState { ActiveTable = "base", Tables = new() {
                ["base"] = new() { From = "definition", Composables = [new() { Kind = "formats", Formats = new() {
                    ["VALUE"] = new() { Mask = "$#,##0.00" },
                } }] },
            } },
        };
        var html = HtmlReportPresentation.Render("<Title>", result, "all", "A4", true);
        var tabloid = HtmlReportPresentation.Render("Print", result, "all", "Tabloid", true, "<unsafe> & cutoff");
        Assert.Contains("size:17in 11in;", tabloid);
        Assert.Contains("&lt;unsafe&gt; &amp; cutoff</p></header>", tabloid);
        Assert.DoesNotContain("<script>", html);
        Assert.Contains("&lt;Title&gt;", html);
        Assert.Contains("Subtotal", html);
        Assert.Contains("All matching rows — sum", html);
        Assert.Contains("size:A4 landscape", html);
        Assert.Equal(3, html.Split("$12.00").Length - 1); // Detail, subtotal, and whole-set total share the mask.
    }

    private static ReportResult Payments() => new()
    {
        Columns = [new("TEAM", "Équipe", "text", false), new("PAID", "Payé", "number", false), new("DAYS", "Jours", "number", false), new("DUE", "Échéance", "date", false)],
        AvailableColumns = [], Page = new() { Index = 2, Size = 25 }, TotalRows = 12345, Ignored = [new("sort", "unknown column 'OLD'")],
        Rows = [new Dictionary<string, object?> { ["TEAM"] = true, ["PAID"] = -1234567.5m, ["DAYS"] = 1.25d, ["DUE"] = new DateTime(2026, 2, 7) }],
        Aggregates = new Dictionary<string, IReadOnlyDictionary<string, object?>> { ["DAYS"] = new Dictionary<string, object?> { ["avg"] = 2.5m, ["countDistinct"] = 3L } },
        BreakTotals = [new(new Dictionary<string, object?> { ["TEAM"] = true }, 1,
            new Dictionary<string, IReadOnlyDictionary<string, object?>> { ["DAYS"] = new Dictionary<string, object?> { ["avg"] = 1.25m } })],
        Document = new ReportState { ActiveTable = "base", Tables = new() {
            ["base"] = new() { From = "definition", Composables = [new() { Kind = "formats", Formats = new() {
                ["PAID"] = new() { Mask = "#,##0.00 $" }, ["DUE"] = new() { Mask = "ddd d mmmm yyyy" },
            } }] },
        } },
    };

    [Theory]
    [InlineData("fr-CA")]
    [InlineData("fr")]
    [InlineData("fr-FR")]
    public void A_French_document_has_French_words_numbers_dates_and_language(string culture)
    {
        var html = HtmlReportPresentation.Render(
            "Paiements", Payments(), "all", "Letter", false, "Ligne de l’hôte", CultureInfo.GetCultureInfo(culture));

        Assert.StartsWith("<!doctype html><html lang=\"fr-CA\">", html);
        // The encoder writes a no-break space as a character reference in cell text.
        var text = System.Net.WebUtility.HtmlDecode(html);
        Assert.Contains("Toutes les lignes correspondantes · 1 ligne sur 12\u00A0345</p>", text);
        Assert.Contains(">Ligne de l’hôte</p>", text);
        Assert.Contains("ne s’appliquent plus\u00A0: <span lang=\"en\">unknown column 'OLD'</span>", text);
        Assert.Contains(">Sommaire</span>", text);
        Assert.Contains(">Équipe\u00A0: vrai</th>", text);
        Assert.Contains(">-1\u00A0234\u00A0567,50 $</td>", text);
        Assert.Contains(">1,25</td>", text);
        Assert.Contains(">sam. 7 février 2026</td>", text);
        Assert.Contains(">Sous-total — moyenne</th>", text);
        Assert.Contains(">Toutes les lignes correspondantes — nombre distinct</th>", text);
        foreach (var english in new[] { "matching", "Summary", "Subtotal", "rows", "1,234" })
            Assert.DoesNotContain(english, text);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("en-CA")]
    [InlineData("de")]
    public void Every_other_culture_gets_the_English_document(string? culture)
    {
        var html = HtmlReportPresentation.Render(
            "Payments", Payments(), "page", "A4", false, null, culture is null ? null : CultureInfo.GetCultureInfo(culture));
        Assert.Equal(HtmlReportPresentation.Render("Payments", Payments(), "page", "A4", false), html);
        Assert.Contains("<html lang=\"en\">", html);
        Assert.Contains("Current page (2) · 1 of 12345 rows", html);
        Assert.Contains(">-1,234,567.50 $</td>", html);
        Assert.Contains(">Sat 7 February 2026</td>", html);
        Assert.Contains("Subtotal — avg", html);
    }

    [Fact]
    public void An_empty_French_document_says_so_and_names_its_page()
    {
        var result = new ReportResult { Columns = [new("A", "A", "text", false)], AvailableColumns = [], Rows = [], Page = new() { Index = 1 }, TotalRows = 0, Ignored = [] };
        var html = HtmlReportPresentation.Render("Vide", result, "page", "A4", false, null, CultureInfo.GetCultureInfo("fr-CA"));
        Assert.Contains("Page actuelle (1) · 0 ligne sur 0</p>", html);
        Assert.Contains(">Aucune ligne correspondante.</td>", html);
    }

    [Fact]
    public void A_date_without_a_time_is_written_in_ISO_order_in_both_languages()
    {
        var result = new ReportResult
        {
            Columns = [new("DUE", "Due", "date", false)], AvailableColumns = [], Page = new(), TotalRows = 1, Ignored = [],
            Rows = [new Dictionary<string, object?> { ["DUE"] = new DateOnly(2026, 12, 3) }],
        };
        Assert.Contains(">2026-12-03</td>", HtmlReportPresentation.Render("Due", result));
        Assert.Contains(">2026-12-03</td>", HtmlReportPresentation.Render("Due", result, "all", "A4", false, null, CultureInfo.GetCultureInfo("fr")));
    }
}
