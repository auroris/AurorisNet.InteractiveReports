using System.Globalization;

namespace InteractiveReport.Core.Formatting;

/// <summary>
/// The separators and calendar names of the two packaged languages. They are spelled out here, and not read
/// from the culture data of the host, so that a file is the same on Windows, on Linux and in invariant
/// globalization mode, and agrees with what the browser shows.
/// </summary>
internal sealed class FormatLanguage
{
    public static readonly FormatLanguage English = new(
        "en",
        ".",
        ",",
        ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
        ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
        ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
        ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);

    public static readonly FormatLanguage CanadianFrench = new(
        "fr-CA",
        ",",
        "\u00A0",
        ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"],
        ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juill.", "août", "sept.", "oct.", "nov.", "déc."],
        ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"],
        ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."]);

    private FormatLanguage(
        string tag, string decimalSeparator, string groupSeparator,
        string[] months, string[] shortMonths, string[] days, string[] shortDays)
    {
        Tag = tag;
        DecimalSeparator = decimalSeparator;
        GroupSeparator = groupSeparator;
        Months = months;
        ShortMonths = shortMonths;
        Days = days;
        ShortDays = shortDays;
    }

    /// <summary>Gets the BCP 47 tag for a document's <c>lang</c> attribute.</summary>
    public string Tag { get; }
    public string DecimalSeparator { get; }
    public string GroupSeparator { get; }
    public IReadOnlyList<string> Months { get; }
    public IReadOnlyList<string> ShortMonths { get; }
    public IReadOnlyList<string> Days { get; }
    public IReadOnlyList<string> ShortDays { get; }

    /// <summary>Returns Canadian French for any French culture, and English for every other one and for none.</summary>
    public static FormatLanguage For(CultureInfo? culture)
        => culture?.TwoLetterISOLanguageName == "fr" ? CanadianFrench : English;

    /// <summary>Rewrites the separators of a number that invariant formatting produced.</summary>
    public string Localize(string invariant)
        => this == English
            ? invariant
            : string.Concat(invariant.Select(c => c switch
            {
                '.' => DecimalSeparator,
                ',' => GroupSeparator,
                _ => c.ToString(),
            }));
}
