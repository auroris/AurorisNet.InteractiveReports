using System.Globalization;
using System.Text;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Metadata;

namespace InteractiveReport.AspNetCore;

/// <summary>
/// Request-side plumbing every HTTP client shares: projecting the exchange onto the
/// transport-neutral request context, refusing bodies not declared as JSON, and naming
/// downloads. Adapters differ in what they produce; how they read a request must not.
/// </summary>
public static class InteractiveReportHttpRequest
{
    /// <summary>
    /// Group endpoint filter that refuses, with 415 and <c>IR-1103</c>, a request to a
    /// body-reading route whose content type is not JSON. A route reads a body exactly when it
    /// declares <c>Accepts("application/json")</c>. Routing already answers another declared
    /// content type with an empty 415, but it lets a request with no <c>Content-Type</c> through,
    /// and such a POST is a simple request: a same-site page can send it with the caller's
    /// cookie and no CORS preflight.
    /// </summary>
    /// <param name="invocation">The current endpoint invocation.</param>
    /// <param name="next">The next filter or the route handler.</param>
    /// <returns>The coded 415 result, or the downstream result.</returns>
    internal static ValueTask<object?> RequireJsonBody(
        EndpointFilterInvocationContext invocation,
        EndpointFilterDelegate next)
    {
        var http = invocation.HttpContext;
        if (http.GetEndpoint()?.Metadata.GetMetadata<IAcceptsMetadata>() is null
            || http.Request.HasJsonContentType())
            return next(invocation);

        return ValueTask.FromResult<object?>(InteractiveReportHttpResult.Error(
            InteractiveReportErrorCodes.UnsupportedContentType,
            StatusCodes.Status415UnsupportedMediaType));
    }

    /// <summary>
    /// Projects the current HTTP exchange onto the request context the server boundary consumes.
    /// </summary>
    /// <param name="http">The current HTTP request and response context.</param>
    /// <returns>The request context carrying the principal, request services, and trace id.</returns>
    public static InteractiveReportRequestContext Context(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        return new InteractiveReportRequestContext
        {
            User = http.User,
            RequestServices = http.RequestServices,
            TraceIdentifier = http.TraceIdentifier,
        };
    }

    /// <summary>The query parameter in which a page states its language to the download route.</summary>
    public const string CultureParameter = "appCulture";

    /// <summary>
    /// Chooses the language of a file made for a request: the page's own language from
    /// <see cref="CultureParameter"/>, then the application's request localization, then the browser's
    /// <c>Accept-Language</c>, then English.
    /// </summary>
    /// <param name="http">The request to read.</param>
    /// <returns>Canadian French or English, the two packaged languages.</returns>
    public static CultureInfo Culture(HttpContext http)
    {
        ArgumentNullException.ThrowIfNull(http);
        try
        {
            return CultureInfo.GetCultureInfo(InteractiveReportLanguage.ForDownload(http));
        }
        catch (CultureNotFoundException)
        {
            // A host in invariant globalization mode knows no culture by name.
            return CultureInfo.InvariantCulture;
        }
    }

    /// <summary>Bounds a posted report document, including requests sent without Content-Length.</summary>
    internal static async Task<T> ReadDocument<T>(HttpContext http, CancellationToken ct) where T : new()
        => await ReadNullableDocument<T>(http, ct) ?? new T();

    internal static async Task<T?> ReadNullableDocument<T>(HttpContext http, CancellationToken ct)
    {
        const int limit = 1024 * 1024;
        static BadHttpRequestException TooLarge() => new("Report documents may contain at most 1 MiB.", StatusCodes.Status413PayloadTooLarge);
        if (http.Request.ContentLength > limit) throw TooLarge();
        using var document = new MemoryStream();
        var buffer = System.Buffers.ArrayPool<byte>.Shared.Rent(16 * 1024);
        try
        {
            int read;
            while ((read = await http.Request.Body.ReadAsync(buffer.AsMemory(), ct)) > 0)
            {
                if (document.Length + read > limit) throw TooLarge();
                document.Write(buffer, 0, read);
            }
            document.Position = 0;
            return System.Text.Json.JsonSerializer.Deserialize<T>(document, IrJson.Options);
        }
        finally { System.Buffers.ArrayPool<byte>.Shared.Return(buffer, clearArray: true); }
    }

    /// <summary>The most characters <see cref="SafeFileName"/> keeps of a stem, before the extension.</summary>
    public const int MaxFileStem = 120;

    /// <summary>
    /// Builds a filesystem-neutral download name: letters, digits, <c>.</c>, <c>-</c>, and <c>_</c>
    /// survive, every run of other characters (spaces, path separators, control characters) becomes
    /// one <c>-</c>, the stem keeps at most <see cref="MaxFileStem"/> characters, and an empty stem
    /// falls back to <c>report</c>.
    /// </summary>
    /// <param name="stem">The human-readable name to sanitize.</param>
    /// <param name="extension">The extension to append, including its leading dot.</param>
    /// <returns>A name safe for a Content-Disposition header on every platform.</returns>
    public static string SafeFileName(string stem, string extension)
    {
        ArgumentNullException.ThrowIfNull(stem);
        ArgumentNullException.ThrowIfNull(extension);
        var safe = new StringBuilder(stem.Length);
        foreach (var character in stem)
        {
            var kept = char.IsLetterOrDigit(character) || character is '.' or '-' or '_' ? character : '-';
            // A run of spaces, punctuation or path and control characters becomes one hyphen.
            if (kept != '-' || safe.Length == 0 || safe[^1] != '-') safe.Append(kept);
        }
        var name = safe.ToString().Trim('.', '-');
        if (name.Length > MaxFileStem) name = name[..MaxFileStem].TrimEnd('.', '-');
        return (name.Length == 0 ? "report" : name) + extension;
    }
}
