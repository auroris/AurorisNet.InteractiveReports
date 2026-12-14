using System.Globalization;

namespace InteractiveReport.Core.Execution;

/// <summary>Resolves report clock rules and names zones in the IANA form that clients recognize.</summary>
internal static class ReportTimeZones
{
    /// <summary>
    /// Windows zones newer than the Windows-to-IANA table in the ICU that .NET reads. Windows added
    /// these in October 2026 for the provinces that stopped changing their clocks. Remove an entry
    /// once <see cref="TimeZoneInfo.TryConvertWindowsIdToIanaId(string, out string)"/> maps it.
    /// </summary>
    private static readonly Dictionary<string, string> NewWindowsZones = new(StringComparer.OrdinalIgnoreCase)
    {
        ["Alberta Standard Time"] = "America/Edmonton",
        ["British Columbia Standard Time"] = "America/Vancouver",
        ["Manitoba Standard Time"] = "America/Winnipeg",
    };

    // Older IANA tables still map Edmonton to the US Mountain rules. Alberta stayed at UTC-6
    // on 1 November 2026. Resolve each boundary separately so earlier winters keep UTC-7.
    private static readonly DateTime AlbertaChange = new(2026, 11, 1);
    private static readonly DateTime AlbertaWinter = new(2026, 12, 1, 12, 0, 0, DateTimeKind.Utc);
    private static readonly TimeZoneInfo Alberta = TimeZoneInfo.TryFindSystemTimeZoneById("Alberta Standard Time", out var zone)
        ? zone : TimeZoneInfo.CreateCustomTimeZone("Alberta Standard Time", TimeSpan.FromHours(-6), "Alberta", "Alberta");

    internal static TimeZoneInfo RulesFor(TimeZoneInfo zone, DateTime date)
    {
        if (date < AlbertaChange || zone.Id is not ("America/Edmonton" or "Canada/Mountain" or "America/Yellowknife"))
            return zone;
        return zone.GetUtcOffset(AlbertaWinter) == TimeSpan.FromHours(-7) ? Alberta : zone;
    }

    /// <summary>
    /// Whether <paramref name="id"/> is in the IANA list that browsers read. On Linux .NET also finds
    /// tzdata files such as <c>Factory</c>, <c>posixrules</c>, <c>localtime</c> and <c>right/…</c>,
    /// which no browser accepts.
    /// </summary>
    internal static bool IsIana(string id) =>
        id == "UTC" || TimeZoneInfo.TryConvertIanaIdToWindowsId(id, out _) || (!HasConversionTable && !IsTzdataFile(id));

    /// <summary>
    /// Whether this runtime can convert IANA ids to Windows ids. Browser WebAssembly ships no such
    /// table, so every conversion fails there and only the tzdata pseudo-zones can be ruled out by name.
    /// </summary>
    private static readonly bool HasConversionTable = TimeZoneInfo.TryConvertIanaIdToWindowsId("America/New_York", out _);

    private static bool IsTzdataFile(string id) =>
        id is "Factory" or "posixrules" or "localtime" ||
        id.StartsWith("right/", StringComparison.Ordinal) || id.StartsWith("posix/", StringComparison.Ordinal);

    /// <summary>
    /// Returns an IANA id for <paramref name="zone"/>: its own when it has one, otherwise its Windows id
    /// converted for <paramref name="region"/> (the server's region when null), then for the world, then
    /// from <see cref="NewWindowsZones"/>. A zone none of these can name keeps its own id.
    /// </summary>
    internal static string DisplayId(TimeZoneInfo zone, string? region = null)
    {
        if (zone.HasIanaId && IsIana(zone.Id)) return zone.Id;
        region ??= ServerRegion();
        if (region is not null && TimeZoneInfo.TryConvertWindowsIdToIanaId(zone.Id, region, out var regional)) return regional;
        if (TimeZoneInfo.TryConvertWindowsIdToIanaId(zone.Id, out var world)) return world;
        return NewWindowsZones.TryGetValue(zone.Id, out var mapped) ? mapped : zone.Id;
    }

    private static string? ServerRegion()
    {
        try { return RegionInfo.CurrentRegion.TwoLetterISORegionName; }
        catch (ArgumentException) { return null; }
    }
}
