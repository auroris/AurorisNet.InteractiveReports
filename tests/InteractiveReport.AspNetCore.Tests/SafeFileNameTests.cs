namespace InteractiveReport.AspNetCore.Tests;

/// <summary>
/// The download name goes into a Content-Disposition header and onto the reader's disk, and its
/// stem is a report title or name that configuration, a route or a saved document supplies.
/// </summary>
public sealed class SafeFileNameTests
{
    [Theory]
    [InlineData("Orders", "Orders.csv")]
    [InlineData("a  b", "a-b.csv")]
    [InlineData("a / b \\ c", "a-b-c.csv")]
    [InlineData("..\\..\\x", "x.csv")]
    [InlineData("../../etc/passwd", "etc-passwd.csv")]
    [InlineData("C:\\Reports\\Q4", "C-Reports-Q4.csv")]
    [InlineData("tab\there\r\nnext", "tab-here-next.csv")]
    [InlineData("v1.2_final-draft", "v1.2_final-draft.csv")]
    [InlineData("Étapes ended: Q4", "Étapes-ended-Q4.csv")]
    [InlineData(".hidden.", "hidden.csv")]
    public void File_names_keep_letters_digits_dots_hyphens_and_underscores(string stem, string expected)
        => Assert.Equal(expected, InteractiveReportHttpRequest.SafeFileName(stem, ".csv"));

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("///")]
    [InlineData("..")]
    [InlineData("-.-")]
    public void A_stem_with_nothing_to_keep_falls_back_to_report(string stem)
        => Assert.Equal("report.html", InteractiveReportHttpRequest.SafeFileName(stem, ".html"));

    [Fact]
    public void A_long_stem_is_cut_at_the_limit_and_never_ends_in_a_separator()
    {
        var limit = InteractiveReportHttpRequest.MaxFileStem;
        Assert.Equal(120, limit);

        var exact = new string('a', limit);
        Assert.Equal(exact + ".csv", InteractiveReportHttpRequest.SafeFileName(exact, ".csv"));
        Assert.Equal(exact + ".csv", InteractiveReportHttpRequest.SafeFileName(exact + "b", ".csv"));

        // The cut lands on the separator, which is then dropped so the extension follows a letter.
        var beforeSeparator = new string('a', limit - 1);
        Assert.Equal(
            beforeSeparator + ".csv",
            InteractiveReportHttpRequest.SafeFileName(beforeSeparator + "--tail", ".csv"));
    }
}
