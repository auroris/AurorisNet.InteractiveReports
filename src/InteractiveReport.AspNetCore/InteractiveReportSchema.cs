using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Expressions;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Validation;
using Microsoft.Extensions.Logging;

namespace InteractiveReport.AspNetCore;

/// <summary>Describes one report's discoverable schema, defaults, presentation, limits, and client capabilities.</summary>
public sealed record InteractiveReportSchema(
    string Name,
    IReadOnlyList<ReportParameterInfo> Parameters,
    string TimeZone,
    string Today,
    string Title,
    IReadOnlyList<ColumnInfo> Columns,
    InteractiveReportEditLink? EditLink,
    InteractiveReportCreateLink? CreateLink,
    IReadOnlyDictionary<string, InteractiveReportColumnOptions>? ColumnOverrides,
    ReportState DefaultState,
    InteractiveReportCapabilities Capabilities,
    IReadOnlyList<string> Features,
    string VisualizationPreview,
    InteractiveReportLimits Limits,
    InteractiveReportAuthorizationHint Authorization);

/// <summary>Describes an application-owned edit link resolved against the report schema.</summary>
/// <remarks><paramref name="Mode"/> is <c>navigate</c> or <c>event</c>.</remarks>
public sealed record InteractiveReportEditLink(string UrlTemplate, string Label, string Target, string Mode);

/// <summary>Describes an application-owned create button. <paramref name="Url"/> is null only in event mode.</summary>
/// <remarks><paramref name="Mode"/> is <c>navigate</c> or <c>event</c>.</remarks>
public sealed record InteractiveReportCreateLink(string? Url, string Label, string Target, string Mode);

/// <summary>Describes presentation behavior applied to one report column.</summary>
public sealed record InteractiveReportColumnOptions(
    bool? HideLabel,
    bool? Sortable,
    bool? Filterable,
    string? HelpText);

/// <summary>Lists expression, aggregate, and chart functions supported by this server.</summary>
public sealed record InteractiveReportCapabilities(
    IReadOnlyList<string> ExpressionFunctions,
    IReadOnlyDictionary<string, IReadOnlyList<string>> AggregateFunctions,
    IReadOnlyDictionary<string, IReadOnlyList<string>> ChartAggregateFunctions);

/// <summary>Reports server-side paging, row, and chart limits for one definition.</summary>
public sealed record InteractiveReportLimits(
    int DefaultPageSize,
    int MaxPageSize,
    int MaxRows,
    int MaxChartPoints,
    int MaxChartSeries,
    int MaxCalendarEvents);

/// <summary>
/// A presentation hint for administration controls. It is not an authorization grant;
/// each administration request is independently authorized.
/// </summary>
public sealed record InteractiveReportAuthorizationHint(bool MayRequestAdministration);

internal static class InteractiveReportSchemaFactory
{
    internal static InteractiveReportSchema Create(ReportDefinition definition, Core.Schema.ReportSchema columns,
        ReportState defaults, DateTimeOffset now, bool mayRequestAdministration, ILogger? logger = null)
    {
        foreach (var key in definition.KeyColumns?.Where(name => !columns.TryGetValue(name, out _)) ?? [])
            logger?.LogWarning(
                "Report {Report}: keyColumns names column '{Column}', which the query does not return; it does not order the rows.",
                definition.Name, key);
        var parameters = ReportParameters.Describe(definition, now);
        return new InteractiveReportSchema(
            Name: definition.Name,
            Parameters: parameters.Parameters,
            TimeZone: parameters.TimeZone,
            Today: parameters.Today,
            Title: definition.Title ?? ColumnModel.Prettify(definition.Name),
            Columns: columns.Select(c => new ColumnInfo(c.Name, c.Label, c.KindName, c.IsComputed)).ToArray(),
            EditLink: ResolveEditLink(definition, columns, logger),
            CreateLink: ResolveCreateLink(definition),
            ColumnOverrides: ResolveColumnOverrides(definition, columns),
            DefaultState: defaults,
            Capabilities: new InteractiveReportCapabilities(
                ExpressionLanguageCatalog.Functions,
                AggregateCatalog.FunctionsByColumnType,
                AggregateCatalog.ChartFunctionsByColumnType),
            // The resolved effective set, in canonical casing and order, so no client needs its
            // own copy of the catalog to interpret it.
            Features: ReportFeatures.Resolve(definition),
            VisualizationPreview: definition.VisualizationPreview.ToString().ToLowerInvariant(),
            Limits: new InteractiveReportLimits(
                definition.DefaultPageSize,
                definition.MaxPageSize,
                definition.MaxRows,
                definition.MaxChartPoints,
                definition.MaxChartSeries,
                definition.MaxCalendarEvents),
            // A presentation hint, not a grant. Every mutation is still evaluated against its
            // concrete action and resource.
            Authorization: new InteractiveReportAuthorizationHint(
                mayRequestAdministration));
    }

    /// <summary>
    /// Rewrites the configured edit-link template onto canonical column names. A template that cannot
    /// be parsed, or that names a column the live schema does not have, disables the edit column
    /// rather than failing the schema request.
    /// </summary>
    private static InteractiveReportEditLink? ResolveEditLink(
        ReportDefinition definition,
        Core.Schema.ReportSchema schema, ILogger? logger)
    {
        if (definition.EditLink is not { } editLink) return null;

        var placeholders = EditLinkTemplate.Parse(editLink.UrlTemplate, out var error);
        var unknown = placeholders?.FirstOrDefault(name => !schema.TryGetValue(name, out _));
        if (placeholders is null || unknown is not null)
        {
            logger?.LogWarning(
                "Report {Report}: editLink.urlTemplate {Problem}; the edit column is disabled.",
                definition.Name,
                placeholders is null ? $"is invalid — {error}" : $"references unknown column '{unknown}'");
            return null;
        }

        return new InteractiveReportEditLink(
            UrlTemplate: EditLinkTemplate.Rewrite(
                editLink.UrlTemplate,
                name => schema.TryGetValue(name, out var col) ? col.Name : name),
            Label: string.IsNullOrWhiteSpace(editLink.Label) ? "Edit" : editLink.Label.Trim(),
            Target: ResolveLinkTarget(editLink.Target),
            Mode: ResolveLinkMode(editLink.Mode));
    }

    /// <summary>
    /// Normalizes the configured create button. It has no schema dependency: the URL is a constant
    /// (validated at load), so nothing here can disable it.
    /// </summary>
    private static InteractiveReportCreateLink? ResolveCreateLink(ReportDefinition definition)
    {
        if (definition.CreateLink is not { } createLink) return null;

        return new InteractiveReportCreateLink(
            Url: string.IsNullOrWhiteSpace(createLink.Url) ? null : createLink.Url.Trim(),
            Label: string.IsNullOrWhiteSpace(createLink.Label) ? "Create" : createLink.Label.Trim(),
            Target: ResolveLinkTarget(createLink.Target),
            Mode: ResolveLinkMode(createLink.Mode));
    }

    private static string ResolveLinkTarget(string? target)
        => string.IsNullOrWhiteSpace(target) ? "_self" : target.Trim();

    private static string ResolveLinkMode(string? mode)
        => string.Equals(mode, "event", StringComparison.OrdinalIgnoreCase) ? "event" : "navigate";

    /// <summary>
    /// Resolves per-column behavior flags, filtered to live schema columns and keyed by canonical
    /// name. Labels are deliberately absent because they ride the synthetic fallback/document-label
    /// channel, so this map exists only when a column carries behavior a client must gate on.
    /// </summary>
    private static IReadOnlyDictionary<string, InteractiveReportColumnOptions>? ResolveColumnOverrides(
        ReportDefinition definition,
        Core.Schema.ReportSchema schema)
    {
        if (definition.Columns is not { Count: > 0 }) return null;

        var result = new Dictionary<string, InteractiveReportColumnOptions>();
        foreach (var (name, over) in definition.Columns)
        {
            if (over is null || !schema.TryGetValue(name, out var col)) continue;
            var helpText = string.IsNullOrWhiteSpace(over.HelpText) ? null : over.HelpText.Trim();
            if (over.HideLabel != true && over.Sortable != false && over.Filterable != false && helpText is null)
                continue;
            result[col.Name] = new InteractiveReportColumnOptions(
                HideLabel: over.HideLabel == true ? true : null,
                Sortable: over.Sortable == false ? false : null,
                Filterable: over.Filterable == false ? false : null,
                HelpText: helpText);
        }
        return result.Count > 0 ? result : null;
    }
}
