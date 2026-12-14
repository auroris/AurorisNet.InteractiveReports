using System.Globalization;

namespace InteractiveReport.Core.Execution;

/// <summary>Validates configured IANA ids and names the server's time zone for display.</summary>
internal static class ReportTimeZones
{
    /// <summary>
    /// Accept IANA ids and exclude the extra tzdata files that .NET can open on Linux.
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
    /// Prefer an IANA label for the server's region. If .NET has no mapping, keep the system id.
    /// The client uses the server's offset to display the cutoff regardless of the label.
    /// </summary>
    internal static string DisplayId(TimeZoneInfo zone, string? region = null)
    {
        if (zone.HasIanaId && IsIana(zone.Id)) return zone.Id;
        region ??= ServerRegion();
        if (region is not null && TimeZoneInfo.TryConvertWindowsIdToIanaId(zone.Id, region, out var regional)) return regional;
        return TimeZoneInfo.TryConvertWindowsIdToIanaId(zone.Id, out var world) ? world : zone.Id;
    }

    private static string? ServerRegion()
    {
        try { return RegionInfo.CurrentRegion.TwoLetterISORegionName; }
        catch (ArgumentException) { return null; }
    }
}
