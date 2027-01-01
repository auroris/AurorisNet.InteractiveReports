using System.Security.Cryptography;
using InteractiveReport.AspNetCore;
using Microsoft.AspNetCore.Http;
using Microsoft.Net.Http.Headers;

namespace InteractiveReport.Client.Json;

/// <summary>
/// Serves the packaged UI bundles and source maps from embedded resources at
/// {prefix}/ui/{file}. The asset endpoint is anonymous by design: the files are public
/// code shipped in the package (anyone can read them on a feed — no data, no secrets),
/// and a session-expired page that cannot even load the script cannot tell the user to
/// sign in. Every data endpoint keeps the full authorization gate.
/// </summary>
internal static class UiEndpoints
{
    private const string ResourcePrefix = "InteractiveReport.Client.Json.Ui.";

    // The build puts a compressed copy beside an asset, under its name with one of these endings. Brotli comes
    // first because it is the smaller of the two.
    private static readonly (string Encoding, string Extension)[] Encodings = [("br", ".br"), ("gzip", ".gz")];

    // ETags hash the content — an assembly-version tag would serve stale 304s across rebuilds
    // of the same version (bitten during development, would bite ops too). Each encoding is a representation of
    // its own, so each has the tag of its own bytes.
    private static readonly Dictionary<string, Asset> Assets = Load();

    private sealed record Representation(string Resource, string ETag);

    private sealed record Asset(Representation Plain, IReadOnlyDictionary<string, Representation> Compressed);

    private static Dictionary<string, Asset> Load()
    {
        var resources = typeof(UiEndpoints).Assembly.GetManifestResourceNames()
            .Where(name => name.StartsWith(ResourcePrefix, StringComparison.Ordinal))
            .ToDictionary(
                name => name[ResourcePrefix.Length..],
                name => new Representation(name, ComputeETag(name)),
                StringComparer.OrdinalIgnoreCase);
        // A copy is a form of its asset and no file that a browser can ask for by name.
        return resources
            .Where(pair => !Encodings.Any(encoding => pair.Key.EndsWith(encoding.Extension, StringComparison.OrdinalIgnoreCase)))
            .ToDictionary(
                pair => pair.Key,
                pair => new Asset(pair.Value, Encodings
                    .Where(encoding => resources.ContainsKey(pair.Key + encoding.Extension))
                    .ToDictionary(encoding => encoding.Encoding, encoding => resources[pair.Key + encoding.Extension])),
                StringComparer.OrdinalIgnoreCase);
    }

    private static string ComputeETag(string resourceName)
    {
        using var stream = typeof(UiEndpoints).Assembly.GetManifestResourceStream(resourceName)!;
        return $"\"{Convert.ToHexString(SHA256.HashData(stream))[..16]}\"";
    }

    /// <summary>
    /// Serves one packaged browser asset, compressed when the browser accepts an encoding that the package holds.
    /// </summary>
    /// <param name="file">The requested asset name.</param>
    /// <param name="ctx">The current HTTP request and response context.</param>
    /// <returns>The asset, a not-modified answer when the browser holds the same form of it, or not found.</returns>
    /// <remarks>Writes <c>Cache-Control</c>, <c>ETag</c>, <c>Vary</c> and <c>Content-Encoding</c>.</remarks>
    internal static IResult Serve(string file, HttpContext ctx)
    {
        // Invariant: pure dictionary lookup — the route value never touches the filesystem.
        if (!Assets.TryGetValue(file, out var asset))
            return Results.NotFound();

        var encoding = ChooseEncoding(
            ctx.Request.GetTypedHeaders().AcceptEncoding,
            Encodings.Select(known => known.Encoding).Where(asset.Compressed.ContainsKey));
        var chosen = encoding is null ? asset.Plain : asset.Compressed[encoding];
        ctx.Response.Headers[HeaderNames.CacheControl] = "no-cache";
        ctx.Response.Headers[HeaderNames.ETag] = chosen.ETag;
        // Without this, a cache would hand the compressed form to a browser that did not ask for it.
        if (asset.Compressed.Count > 0) ctx.Response.Headers.Append(HeaderNames.Vary, HeaderNames.AcceptEncoding);

        // A server in between may have weakened the tag, for example by compressing an uncompressed answer.
        var tag = new EntityTagHeaderValue(chosen.ETag);
        if (ctx.Request.GetTypedHeaders().IfNoneMatch.Any(held =>
                held.Equals(EntityTagHeaderValue.Any) || held.Compare(tag, useStrongComparison: false)))
            return Results.StatusCode(StatusCodes.Status304NotModified);

        if (encoding is not null) ctx.Response.Headers[HeaderNames.ContentEncoding] = encoding;
        var stream = typeof(UiEndpoints).Assembly.GetManifestResourceStream(chosen.Resource)!;
        return Results.Stream(stream, ContentType(file));
    }

    /// <summary>
    /// Chooses the available encoding that the browser likes best. Between equals, the first available one wins.
    /// </summary>
    /// <param name="accepted">The parsed <c>Accept-Encoding</c> header.</param>
    /// <param name="available">The encodings the asset has, the smallest form first.</param>
    /// <returns>The encoding, or <see langword="null"/> for the plain asset.</returns>
    internal static string? ChooseEncoding(
        IList<StringWithQualityHeaderValue> accepted,
        IEnumerable<string> available)
    {
        // A browser that sends no header accepts anything, but it also never asked for compression.
        if (accepted.Count == 0) return null;
        double? Quality(string name) => accepted
            .Where(item => item.Value.Equals(name, StringComparison.OrdinalIgnoreCase))
            .Select(item => item.Quality ?? 1)
            .Cast<double?>()
            .FirstOrDefault();
        var others = Quality("*");
        // The plain form is always acceptable unless the browser ranks it.
        var best = Quality("identity") ?? 0;
        string? chosen = null;
        foreach (var encoding in available)
        {
            var quality = Quality(encoding) ?? others ?? 0;
            if (quality <= 0 || quality < best || chosen is not null && quality == best) continue;
            best = quality;
            chosen = encoding;
        }
        return chosen;
    }

    /// <summary>
    /// Maps an embedded asset extension to its HTTP content type.
    /// </summary>
    /// <param name="file">The asset name whose extension determines the media type.</param>
    /// <returns>The HTTP content type for the requested asset.</returns>
    private static string ContentType(string file) => Path.GetExtension(file).ToLowerInvariant() switch
    {
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".html" => "text/html; charset=utf-8",
        ".svg" => "image/svg+xml",
        ".json" or ".map" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    };
}
