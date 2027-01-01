using System.Globalization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Localization;

namespace InteractiveReport.AspNetCore;

/// <summary>Chooses one of the two packaged languages, <c>en</c> and <c>fr-CA</c>, for a request.</summary>
internal static class InteractiveReportLanguage
{
    public const string English = "en";
    public const string CanadianFrench = "fr-CA";

    /// <summary>
    /// Respects an application's RequestLocalization middleware when present, then negotiates the
    /// two packaged locales directly for the standalone pages. Components embedded by a host continue to
    /// inherit that host page's lang.
    /// </summary>
    /// <param name="ctx">The current HTTP request.</param>
    /// <returns>The selected supported language code.</returns>
    public static string ForPage(HttpContext ctx)
    {
        var requestCulture = ctx.Features.Get<IRequestCultureFeature>()
            ?.RequestCulture.UICulture.Name;
        var configured = Supported(requestCulture);
        if (configured is not null) return configured;

        var bestLanguage = English;
        var bestQuality = -1d;
        foreach (var item in ctx.Request.Headers.AcceptLanguage.ToString().Split(','))
        {
            var parts = item.Trim().Split(';', 2);
            var candidate = Supported(parts[0]);
            if (candidate is null) continue;

            var quality = 1d;
            if (parts.Length == 2)
            {
                var parameter = parts[1].Trim();
                if (parameter.StartsWith("q=", StringComparison.OrdinalIgnoreCase)
                    && (!double.TryParse(parameter[2..], NumberStyles.AllowDecimalPoint,
                        CultureInfo.InvariantCulture, out quality)
                        || quality <= 0))
                    continue;
            }
            if (quality <= bestQuality) continue;
            bestLanguage = candidate;
            bestQuality = quality;
        }
        return bestLanguage;
    }

    /// <summary>
    /// Chooses the language of a file that a page requests. The page knows its own language, which the
    /// browser's preferences need not match, so what it says comes first. A page in a third language gets
    /// English, as the report element does.
    /// </summary>
    /// <param name="ctx">The current HTTP request.</param>
    /// <returns>The selected supported language code.</returns>
    public static string ForDownload(HttpContext ctx)
    {
        var page = ctx.Request.Query[InteractiveReportHttpRequest.CultureParameter].ToString();
        return string.IsNullOrWhiteSpace(page) ? ForPage(ctx) : Supported(page.Trim()) ?? English;
    }

    /// <summary>
    /// Maps a requested culture to one of the packaged UI languages.
    /// </summary>
    /// <param name="language">The requested locale or language tag.</param>
    /// <returns>The supported language code, or <see langword="null"/> when no match exists.</returns>
    private static string? Supported(string? language)
    {
        if (string.IsNullOrWhiteSpace(language)) return null;
        if (language.Equals("fr", StringComparison.OrdinalIgnoreCase)
            || language.StartsWith("fr-", StringComparison.OrdinalIgnoreCase))
            return CanadianFrench;
        if (language.Equals("en", StringComparison.OrdinalIgnoreCase)
            || language.StartsWith("en-", StringComparison.OrdinalIgnoreCase))
            return English;
        return null;
    }
}
