using System.Globalization;
using System.Text.Json;
using InteractiveReport.Core.Model;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Configuration.Json;

namespace InteractiveReport.AspNetCore;

/// <summary>Retains parameter declaration order and scalar types that IConfiguration flattens in JSON settings.</summary>
internal sealed class ParameterConfiguration
{
    private readonly IReadOnlyList<IConfigurationProvider> _providers;
    private readonly Dictionary<(IConfigurationProvider, string), JsonElement> _originals = [];

    private ParameterConfiguration(IConfiguration configuration, IReadOnlyList<IConfigurationSection> sections)
    {
        _providers = (configuration as IConfigurationRoot)?.Providers.ToArray() ?? [];
        // IConfiguration exposes sorted keys and strings. Read each contributing JSON source once,
        // retaining only the parameter-related subtrees. Other providers use their effective scalar values.
        foreach (var provider in _providers)
        {
            var relevant = sections.Where(s => provider.TryGet(s.Path, out _) || provider.GetChildKeys([], s.Path).Any()).ToArray();
            if (relevant.Length == 0) continue;
            using var stream = provider switch
            {
                JsonConfigurationProvider file when file.Source.FileProvider?.GetFileInfo(file.Source.Path!) is { Exists: true } info
                    => info.CreateReadStream(),
                JsonStreamConfigurationProvider json when json.Source.Stream is MemoryStream memory
                    => new MemoryStream(memory.ToArray(), writable: false),
                _ => null,
            };
            if (stream is null) continue;
            using var document = JsonDocument.Parse(stream, new() { AllowTrailingCommas = true, CommentHandling = JsonCommentHandling.Skip });
            foreach (var section in relevant)
            {
                var node = document.RootElement;
                foreach (var key in section.Path.Split(ConfigurationPath.KeyDelimiter))
                {
                    node = node.ValueKind == JsonValueKind.Object
                        ? node.EnumerateObject().FirstOrDefault(p => string.Equals(p.Name, key, StringComparison.OrdinalIgnoreCase)).Value
                        : default;
                }
                if (node.ValueKind != JsonValueKind.Undefined)
                    Index(provider, section.Path, node.Clone());
            }
        }
    }

    private void Index(IConfigurationProvider provider, string path, JsonElement value)
    {
        _originals[(provider, path.ToUpperInvariant())] = value;
        if (value.ValueKind == JsonValueKind.Object)
            foreach (var p in value.EnumerateObject()) Index(provider, ConfigurationPath.Combine(path, p.Name), p.Value);
        else if (value.ValueKind == JsonValueKind.Array)
        {
            var index = 0;
            foreach (var item in value.EnumerateArray()) Index(provider, ConfigurationPath.Combine(path, (index++).ToString(CultureInfo.InvariantCulture)), item);
        }
    }

    internal static void Bind(IConfiguration configuration, IConfigurationSection section, InteractiveReportOptions options)
    {
        var reports = section.GetSection("Reports").GetChildren().ToArray();
        var sections = reports.SelectMany(report => report.GetChildren().Where(c => Is(c, "parameters") || Is(c, "timeZone"))
            .Concat(report.GetSection("defaultState").GetChildren().Where(c => Is(c, "parameters") || Is(c, "asOf")))).ToArray();
        static bool Is(IConfigurationSection section, string key) => section.Key.Equals(key, StringComparison.OrdinalIgnoreCase);
        if (sections.Length == 0) return;
        var paths = sections.Select(s => s.Path).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var source = new ParameterConfiguration(configuration, sections);
        foreach (var report in reports)
        {
            if (!options.Reports.TryGetValue(report.Key, out var definition)) continue;
            var declared = report.GetSection("parameters");
            InvalidOperationException Error(string path, string reason) => new($"Report '{report.Key}': {path}: {reason}");
            if (paths.Contains(declared.Path))
            {
                if (source.Kind(declared) != JsonValueKind.Object) throw Error("parameters", "parameters must be an object");
                definition.Parameters = new(StringComparer.OrdinalIgnoreCase);
                foreach (var entry in source.Children(declared, report.Key))
                {
                    var path = "parameters." + entry.Key;
                    if (source.Kind(entry) != JsonValueKind.Object) throw Error(path, "a parameter specification is required");
                    var type = source.Text(entry.GetSection("type")) switch
                    {
                        "text" => ReportParameterType.Text, "number" => ReportParameterType.Number,
                        "date" => ReportParameterType.Date, "period" => ReportParameterType.Period, _ => (ReportParameterType?)null,
                    };
                    var spec = new ReportParameterSpec { Type = type, Label = source.Text(entry.GetSection("label")) };
                    foreach (var field in entry.GetChildren())
                    {
                        switch (field.Key.ToLowerInvariant())
                        {
                            case "default":
                                spec.Default = source.Value(field, type == ReportParameterType.Number);
                                if (spec.Default.Value.ValueKind == JsonValueKind.Null) throw Error(path + ".default", "invalid default for parameter type");
                                break;
                            case "required":
                                if (source.Original(field) is { ValueKind: not (JsonValueKind.True or JsonValueKind.False) } || !bool.TryParse(field.Value, out var required))
                                    throw Error(path + ".required", "required must be true or false");
                                spec.Required = required;
                                break;
                            case "choices":
                                if (type != ReportParameterType.Text) throw Error(path + ".choices", "choices require a text parameter");
                                if (source.Kind(field) != JsonValueKind.Array) throw Error(path + ".choices", "choices must contain 1 to 200 entries");
                                spec.Choices = field.GetChildren().Select(c => new ReportParameterChoice
                                {
                                    Value = source.Text(c.GetSection("value")), Label = source.Text(c.GetSection("label")),
                                }).ToList();
                                break;
                        }
                    }
                    definition.Parameters.Add(entry.Key, spec);
                }
            }
            var zone = report.GetSection("timeZone");
            if (paths.Contains(zone.Path) && source.Text(zone) is null) throw Error("timeZone", "timeZone must be a recognized IANA zone");
            var defaults = report.GetSection("defaultState:parameters");
            if (paths.Contains(defaults.Path))
            {
                if (source.Kind(defaults) != JsonValueKind.Object) throw Error("defaultState.parameters", "parameters must be an object");
                definition.DefaultState ??= new();
                definition.DefaultState.Parameters = defaults.GetChildren().ToDictionary(
                    c => c.Key, c => source.Value(c, definition.Parameters?.GetValueOrDefault(c.Key)?.Type == ReportParameterType.Number));
            }
            var cutoff = report.GetSection("defaultState:asOf");
            if (paths.Contains(cutoff.Path) && source.Text(cutoff) is null) throw Error("defaultState.asOf", "asOf must be an ISO 8601 UTC instant ending in Z");
        }
    }

    private IEnumerable<IConfigurationSection> Children(IConfigurationSection section, string reportName)
    {
        var children = section.GetChildren().ToDictionary(c => c.Key, StringComparer.OrdinalIgnoreCase);
        foreach (var provider in _providers)
        {
            if (!_originals.TryGetValue((provider, section.Path.ToUpperInvariant()), out var node) || node.ValueKind != JsonValueKind.Object)
                continue;
            // IConfiguration merges case variants. A single JSON object must still declare each name only once.
            var declared = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var property in node.EnumerateObject())
            {
                if (!declared.Add(property.Name))
                    throw new InvalidOperationException($"Report '{reportName}': parameters.{property.Name}: parameter name conflicts with another binding");
                if (children.Remove(property.Name, out var child)) yield return child;
            }
        }
        foreach (var child in children.Values) yield return child;
    }

    private JsonElement? Original(IConfigurationSection section)
    {
        foreach (var provider in _providers.Reverse())
        {
            if (_originals.TryGetValue((provider, section.Path.ToUpperInvariant()), out var value)) return value;
            if (provider.TryGet(section.Path, out _)) break;
        }
        return null;
    }

    private JsonValueKind Kind(IConfigurationSection section)
    {
        if (Original(section) is { } original) return original.ValueKind;
        if (section.Value is not null) return JsonValueKind.String;
        var children = section.GetChildren().ToArray();
        if (children.Length == 0) return JsonValueKind.Null;
        return children.All(c => int.TryParse(c.Key, out _)) ? JsonValueKind.Array : JsonValueKind.Object;
    }

    private string? Text(IConfigurationSection section) => Kind(section) == JsonValueKind.String ? section.Value : null;

    private JsonElement Value(IConfigurationSection section, bool numeric = false)
    {
        if (Kind(section) == JsonValueKind.Object)
            return JsonSerializer.SerializeToElement(section.GetChildren().ToDictionary(c => c.Key, c => Value(c)));
        if (Kind(section) == JsonValueKind.Array)
            return JsonSerializer.SerializeToElement(section.GetChildren().Select(c => Value(c)));
        if (Original(section) is { } original) return original;
        if (numeric && section.Value is { } text && decimal.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out var number))
        {
            // An environment or command-line override can carry more digits than CLR decimal retains.
            // Keep its JSON token for schema/default echo; binding performs its own decimal-range check.
            try { return JsonSerializer.Deserialize<JsonElement>(text); }
            catch (JsonException) { return JsonSerializer.SerializeToElement(number); }
        }
        return JsonSerializer.SerializeToElement(section.Value);
    }
}
