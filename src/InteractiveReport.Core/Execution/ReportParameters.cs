using System.Data;
using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Validation;

namespace InteractiveReport.Core.Execution;

/// <summary>Validates declared reader parameters and resolves request-scoped defaults and SQL bindings.</summary>
internal static partial class ReportParameters
{
    private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;
    private static readonly JsonElement Null = JsonSerializer.SerializeToElement<object?>(null);
    private static readonly string[] PeriodSuffixes = ["From", "To", "Start", "End", "StartSeconds", "EndSeconds", "EndMs"];

    [GeneratedRegex(@"\A[A-Za-z][A-Za-z0-9_]{0,29}\z", RegexOptions.CultureInvariant)]
    private static partial Regex NamePattern();
    [GeneratedRegex(@"\A[pP][0-9]+\z", RegexOptions.CultureInvariant)]
    private static partial Regex ComposerName();
    [GeneratedRegex(@"(?<![\w@:$#])([@:])([A-Za-z][\w$#]*)", RegexOptions.CultureInvariant)]
    private static partial Regex Placeholder();

    /// <summary>Rejects malformed definitions before they can be used to bind SQL.</summary>
    public static void ValidateDefinition(ReportDefinition definition)
    {
        _ = Zone(definition);
        var declared = definition.Parameters ?? [];
        void Fail(string path, string reason) => throw new InvalidOperationException($"Report '{definition.Name}': {path}: {reason}");
        if (declared.Count > 20) Fail("parameters", "at most 20 parameters are allowed");
        var names = new HashSet<string>(definition.ContextParams?.Keys ?? Enumerable.Empty<string>(), StringComparer.OrdinalIgnoreCase);
        if (!names.Add("asOf") && declared.Count > 0) Fail("parameters.asOf", "parameter name conflicts with another binding");
        if (!names.Add("asOfSeconds") && declared.Count > 0) Fail("parameters.asOfSeconds", "parameter name conflicts with another binding");
        foreach (var (name, spec) in declared)
        {
            var path = "parameters." + name;
            if (!NamePattern().IsMatch(name)) Fail(path, "invalid parameter name");
            if (!names.Add(name)) Fail(path, "parameter name conflicts with another binding");
            if (spec is null) throw new InvalidOperationException($"Report '{definition.Name}': {path}: a parameter specification is required");
            if (spec.Type is null || !Enum.IsDefined(spec.Type.Value)) Fail(path + ".type", "type must be text, number, date or period");
            if (spec.Label is null || string.IsNullOrWhiteSpace(spec.Label) || spec.Label.Length > 100)
                Fail(path + ".label", "label must contain 1 to 100 characters");
            if (spec.Type == ReportParameterType.Period)
                foreach (var suffix in PeriodSuffixes)
                    if (!names.Add(name + suffix)) Fail(path, "parameter name conflicts with another binding");
            if (spec.Choices is { } choices)
            {
                if (spec.Type != ReportParameterType.Text) Fail(path + ".choices", "choices require a text parameter");
                if (choices.Count is < 1 or > 200) Fail(path + ".choices", "choices must contain 1 to 200 entries");
                var values = new HashSet<string>(StringComparer.Ordinal);
                for (var i = 0; i < choices.Count; i++)
                {
                    var choice = choices[i];
                    if (choice?.Value is not { Length: >= 1 and <= 200 } value || !values.Add(value))
                        Fail($"{path}.choices[{i}].value", "choice values must be unique strings of 1 to 200 characters");
                    if (string.IsNullOrWhiteSpace(choice?.Label)) Fail($"{path}.choices[{i}].label", "a choice label is required");
                }
            }
            if (spec.Default is not { } element) continue;
            var token = element.ValueKind == JsonValueKind.String ? element.GetString() : null;
            var valid = spec.Type switch
            {
                ReportParameterType.Text => token is { Length: <= 200 },
                ReportParameterType.Number => DecimalValue(element, out _),
                ReportParameterType.Date => token == "today" || Date(token, out _),
                ReportParameterType.Period => token is "thisMonth" or "lastMonth" or "lastQuarter",
                _ => false,
            };
            if (!valid) Fail(path + ".default", "invalid default for parameter type");
            if (spec.Choices is { } allowed && !allowed.Any(c => c.Value == token?.Trim()))
                Fail(path + ".default", "default must be one of the declared choices");
        }
        if (definition.DefaultState is { } defaults)
        {
            var detached = new ReportState { Parameters = defaults.Parameters, AsOf = defaults.AsOf };
            try { _ = ResolveValues(definition, detached, DateTimeOffset.UtcNow, requireValues: false); }
            catch (ReportValidationException ex) { Fail(ex.Errors[0].Path, ex.Errors[0].Message); }
        }
    }

    /// <summary>Returns effective schema defaults and the civil date in the report's time zone.</summary>
    public static (IReadOnlyList<ReportParameterInfo> Parameters, string TimeZone, string Today) Describe(
        ReportDefinition definition, DateTimeOffset now)
    {
        var zone = Zone(definition);
        var today = Today(zone, now);
        var parameters = (definition.Parameters ?? []).Select(pair => new ReportParameterInfo(pair.Key,
            pair.Value.Type!.Value.ToString().ToLowerInvariant(), pair.Value.Label!, pair.Value.Required,
            pair.Value.Default is null ? null : Default(pair.Value, today), pair.Value.Choices)).ToArray();
        return (parameters, ReportTimeZones.DisplayId(zone), Iso(today));
    }

    /// <summary>
    /// The report zone's UTC offset in whole minutes at the document's cutoff, or null without one.
    /// Clients shift the cutoff by it to show local time without recognizing the zone's name.
    /// </summary>
    internal static int? CutoffOffsetMinutes(ReportDefinition definition, ReportState document) =>
        document.AsOf is { } text && DateTimeOffset.TryParse(text, Invariant,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var cutoff)
            ? (int)Math.Round(ReportTimeZones.RulesFor(Zone(definition), cutoff.UtcDateTime).GetUtcOffset(cutoff).TotalMinutes)
            : null;

    private static TimeZoneInfo Zone(ReportDefinition definition)
    {
        if (definition.TimeZone is null) return TimeZoneInfo.Local;
        if (ReportTimeZones.IsIana(definition.TimeZone) &&
            TimeZoneInfo.TryFindSystemTimeZoneById(definition.TimeZone, out var zone) &&
            (zone.HasIanaId || definition.TimeZone == "UTC")) return zone;
        throw new InvalidOperationException($"Report '{definition.Name}': timeZone: timeZone must be a recognized IANA zone");
    }

    private static DateOnly Today(TimeZoneInfo zone, DateTimeOffset now) =>
        DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(now, ReportTimeZones.RulesFor(zone, now.UtcDateTime)).DateTime);
    private static bool Date(string? text, out DateOnly value) =>
        DateOnly.TryParseExact(text, "yyyy-MM-dd", Invariant, DateTimeStyles.None, out value);
    private static bool DecimalValue(JsonElement value, out decimal number)
    {
        number = default;
        if (value.ValueKind != JsonValueKind.Number || !value.TryGetDecimal(out number)) return false;
        if (decimal.Abs(number) != decimal.MaxValue) return true;
        // TryGetDecimal rounds a fractional overflow of less than 0.5 down to MaxValue. At this
        // boundary both numbers have the same magnitude, so compare their significant digits.
        var raw = value.GetRawText();
        var exp = raw.IndexOfAny(['e', 'E']);
        var digits = (exp < 0 ? raw : raw[..exp]).Replace(".", "").TrimStart('-', '0').TrimEnd('0');
        return string.CompareOrdinal(digits, "79228162514264337593543950335") <= 0;
    }

    private static string Iso(DateOnly date) => date.ToString("yyyy-MM-dd", Invariant);
    private static JsonElement Default(ReportParameterSpec spec, DateOnly today)
    {
        if (spec.Default is not { } value) return Null;
        if (spec.Type == ReportParameterType.Date && value.GetString() == "today") return JsonSerializer.SerializeToElement(Iso(today));
        if (spec.Type == ReportParameterType.Text)
        {
            var text = value.GetString()?.Trim();
            return string.IsNullOrEmpty(text) ? Null : JsonSerializer.SerializeToElement(text);
        }
        if (spec.Type != ReportParameterType.Period) return value;
        var first = new DateOnly(today.Year, today.Month, 1);
        var (start, months) = value.GetString() switch
        {
            "thisMonth" => (first, 1),
            "lastMonth" => (first.AddMonths(-1), 1),
            _ => (first.AddMonths(-((first.Month - 1) % 3) - 3), 3),
        };
        var lastMonth = start.AddMonths(months - 1);
        var end = new DateOnly(lastMonth.Year, lastMonth.Month, DateTime.DaysInMonth(lastMonth.Year, lastMonth.Month));
        return Period(start, end);
    }

    private static JsonElement Period(DateOnly from, DateOnly to) => JsonSerializer.SerializeToElement(new { from = Iso(from), to = Iso(to) });
    private static string CutoffText(DateTimeOffset instant) => instant.UtcDateTime.ToString(
        instant.Ticks % TimeSpan.TicksPerMillisecond == 0 ? "yyyy-MM-dd'T'HH:mm:ss.fff'Z'" : "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'",
        Invariant);

    /// <summary>Validates and updates the detached document with all resolved choices and its effective cutoff.</summary>
    public static void Resolve(ReportDefinition definition, ReportState document, DateTimeOffset now) =>
        _ = ResolveValues(definition, document, now, requireValues: true);

    internal sealed record BoundValue(DbType Type, object? Value);

    private static Dictionary<string, BoundValue> ResolveValues(ReportDefinition definition, ReportState document,
        DateTimeOffset now, bool requireValues)
    {
        var errors = new List<ValidationError>();
        var declared = definition.Parameters ?? [];
        var inputs = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
        foreach (var (key, value) in document.Parameters ?? [])
        {
            if (!declared.Keys.Contains(key, StringComparer.OrdinalIgnoreCase))
                errors.Add(new("parameters." + key, "unknown report parameter"));
            else if (!inputs.TryAdd(key, value))
                errors.Add(new("parameters." + key, "parameter name is duplicated ignoring case"));
        }
        var cutoff = now.ToUniversalTime();
        if (document.AsOf is { } text)
        {
            string[] formats = ["yyyy-MM-dd'T'HH:mm:ss'Z'", "yyyy-MM-dd'T'HH:mm:ss.FFFFFFF'Z'"];
            if (text.EndsWith(".Z", StringComparison.Ordinal) || !DateTimeOffset.TryParseExact(text, formats, Invariant, DateTimeStyles.AssumeUniversal, out var supplied))
                errors.Add(new("asOf", "asOf must be an ISO 8601 UTC instant ending in Z"));
            else if (supplied < cutoff) cutoff = supplied;
        }
        var bindings = new Dictionary<string, BoundValue>(StringComparer.OrdinalIgnoreCase);
        if (declared.Count > 0)
        {
            var zone = Zone(definition);
            var today = Today(zone, now);
            var resolved = new Dictionary<string, JsonElement>();
            foreach (var (name, spec) in declared)
            {
                var before = errors.Count;
                var value = inputs.TryGetValue(name, out var supplied) ? supplied : Default(spec, today);
                resolved[name] = BindValue(name, spec, value, zone, cutoff, bindings, errors);
                if (spec.Required && requireValues && errors.Count == before && resolved[name].ValueKind == JsonValueKind.Null)
                    errors.Add(new("parameters." + name, "a value is required"));
            }
            bindings.Add("asOf", new(DbType.DateTimeOffset, cutoff));
            bindings.Add("asOfSeconds", new(DbType.Int64, cutoff.ToUnixTimeSeconds()));
            if (errors.Count == 0) document.Parameters = resolved;
        }
        if (errors.Count != 0) throw new ReportValidationException(errors);
        if (declared.Count > 0 || document.AsOf is not null) document.AsOf = CutoffText(cutoff);
        return bindings;
    }

    private static JsonElement BindValue(string name, ReportParameterSpec spec, JsonElement value, TimeZoneInfo zone,
        DateTimeOffset cutoff, Dictionary<string, BoundValue> binds, List<ValidationError> errors)
    {
        var path = "parameters." + name;
        var empty = value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined;
        var text = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        switch (spec.Type)
        {
            case ReportParameterType.Text:
                if (!empty && (text is null || text.Length > 200)) errors.Add(new(path, "text must be a string of at most 200 characters"));
                var trimmed = text?.Trim();
                if (string.IsNullOrEmpty(trimmed)) trimmed = null;
                if (trimmed is not null && spec.Choices is { } choices && !choices.Any(c => c.Value == trimmed))
                    errors.Add(new(path, "value must be one of the declared choices"));
                binds[name] = new(DbType.String, trimmed);
                return JsonSerializer.SerializeToElement(trimmed);
            case ReportParameterType.Number:
                decimal? number = null;
                if (!empty)
                {
                    if (DecimalValue(value, out var n)) number = n;
                    else errors.Add(new(path, "number must be a JSON number in the decimal range"));
                }
                binds[name] = new(DbType.Decimal, number);
                return number is null ? Null : value;
            case ReportParameterType.Date:
                DateOnly? day = null;
                if (!empty)
                {
                    if (Date(text, out var date)) day = date;
                    else errors.Add(new(path, "date must be in YYYY-MM-DD form"));
                }
                binds[name] = new(DbType.Date, day?.ToDateTime(TimeOnly.MinValue));
                return day is null ? Null : value;
            case ReportParameterType.Period:
                DateOnly? from = null, to = null;
                if (!empty && value.ValueKind != JsonValueKind.Object)
                    errors.Add(new(path, "period must be an object with from and to dates"));
                else if (!empty)
                {
                    foreach (var field in value.EnumerateObject())
                        if (field.Name is not ("from" or "to")) errors.Add(new(path + "." + field.Name, "unknown period field"));
                    from = Part("from", out var hasFrom);
                    to = Part("to", out var hasTo);
                    if (hasFrom != hasTo) errors.Add(new(path + (hasFrom ? ".to" : ".from"), "both period dates are required"));
                    if (from > to) errors.Add(new(path + ".to", "to must be on or after from"));
                }
                binds[name + "From"] = new(DbType.Date, from?.ToDateTime(TimeOnly.MinValue));
                binds[name + "To"] = new(DbType.Date, to?.ToDateTime(TimeOnly.MinValue));
                DateTimeOffset? begin = from is { } start ? Midnight(start, zone) : null;
                binds[name + "Start"] = new(DbType.DateTimeOffset, begin);
                binds[name + "StartSeconds"] = new(DbType.Int64, begin?.ToUnixTimeSeconds());
                DateTimeOffset? end = null;
                if (to is { } last)
                {
                    end = last == DateOnly.MaxValue ? cutoff : Midnight(last.AddDays(1), zone);
                    if (end > cutoff) end = cutoff;
                }
                binds[name + "End"] = new(DbType.DateTimeOffset, end);
                binds[name + "EndSeconds"] = new(DbType.Int64, end?.ToUnixTimeSeconds());
                binds[name + "EndMs"] = new(DbType.Int64, end?.ToUnixTimeMilliseconds());
                return from.HasValue && to.HasValue ? Period(from.Value, to.Value) : Null;
            default: throw new InvalidOperationException($"Unknown report parameter type for '{name}'.");
        }

        DateOnly? Part(string field, out bool present)
        {
            present = value.TryGetProperty(field, out var part) && part.ValueKind != JsonValueKind.Null;
            if (!present) return null;
            if (part.ValueKind == JsonValueKind.String && Date(part.GetString(), out var day)) return day;
            errors.Add(new(path + "." + field, "date must be in YYYY-MM-DD form"));
            return null;
        }
    }

    private static DateTimeOffset Midnight(DateOnly day, TimeZoneInfo zone)
    {
        var local = day.ToDateTime(TimeOnly.MinValue);
        zone = ReportTimeZones.RulesFor(zone, local);
        while (zone.IsInvalidTime(local)) local = local.AddMinutes(30);
        return new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(local, zone));
    }

    /// <summary>Filters reader-controlled bindings to referenced tokens and keeps trusted context parameters intact.</summary>
    internal static (ReportDefinition Definition, IReadOnlyDictionary<string, object?> Binds) Bind(
        ReportDefinition definition, ReportState document, DateTimeOffset now, IReadOnlyDictionary<string, object?> context,
        bool discovery = false)
    {
        var reader = ResolveValues(definition, document, now, requireValues: !discovery);
        if (reader.Count == 0) return (definition, context);
        var binds = new Dictionary<string, object?>(context, StringComparer.OrdinalIgnoreCase);
        var aliases = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var sql = definition.Sql;
        var rewritten = new StringBuilder(sql.Length);
        var cursor = 0;
        foreach (var (start, length) in SqlCodeScanner.CodeSpans(sql, definition.Dialect))
        {
            foreach (Match token in Placeholder().Matches(sql.Substring(start, length)))
            {
                var name = token.Groups[2].Value;
                if (!reader.TryGetValue(name, out var binding)) continue;
                if (context.Keys.Contains(name, StringComparer.OrdinalIgnoreCase))
                    throw new InvalidOperationException($"Report '{definition.Name}': parameters.{name}: parameter name conflicts with another binding");
                if (!aliases.TryGetValue(name, out var alias))
                {
                    alias = name;
                    // Oracle also restricts the length and vocabulary of bind identifiers.
                    if (definition.Dialect is ReportDialect.Oracle or ReportDialect.Oracle11g || ComposerName().IsMatch(name))
                    {
                        var index = aliases.Count;
                        do alias = "ir_prm_" + (index++).ToString(Invariant);
                        while (sql.Contains(alias, StringComparison.OrdinalIgnoreCase) || binds.ContainsKey(alias));
                    }
                    aliases.Add(name, alias);
                    binds.Add(alias, binding);
                }
                if (name == alias) continue;
                var position = start + token.Groups[2].Index;
                rewritten.Append(sql, cursor, position - cursor).Append(alias);
                cursor = position + name.Length;
            }
        }
        if (cursor == 0) return (definition, binds);
        return (definition.WithSql(rewritten.Append(sql, cursor, sql.Length - cursor).ToString()), binds);
    }
}
