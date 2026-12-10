// Report-owned input values are resolved before compilation and only the base SQL receives their bindings.
import { DocumentValidationError } from "./compiler.js";
import Big from "big.js";
import { rawNumberText } from "../shared/report-json.js";

const datePattern = /^\d{4}-\d{2}-\d{2}$/;
const parameterName = /^[A-Za-z][A-Za-z0-9_]{0,29}$/;
const periodSuffixes = ["From", "To", "Start", "End", "StartSeconds", "EndSeconds"];
const periodDefaults = ["thisMonth", "lastMonth", "lastQuarter"];
const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value) && rawNumberText(value) === undefined;
const decimalMax = new Big("79228162514264337593543950335");
const int64Min = new Big("-9223372036854775808");
const int64Max = new Big("9223372036854775807");
const isDecimal = value => rawNumberText(value) !== undefined
    ? /^-?\d/.test(rawNumberText(value)) && new Big(rawNumberText(value)).abs().lte(decimalMax)
    : typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 2 ** 96;

/** Verifies an actual Gregorian calendar date in the same range as DateOnly. */
function validDay(value) {
    if (typeof value !== "string" || !datePattern.test(value) || value.startsWith("0000")) return false;
    const date = new Date(value + "T00:00:00Z");
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Checks names, expanded binds, text choices and typed defaults when a definition is registered. */
export function validateParameterDefinition(def, now = new Date()) {
    const invalid = (path, message) => { throw new Error(`Report '${def.name}': ${path}: ${message}`); };
    if (Object.hasOwn(def, "timeZone")) {
        try {
            if (typeof def.timeZone !== "string" || /^[+-]/.test(def.timeZone)) throw new RangeError();
            new Intl.DateTimeFormat("en", { timeZone: def.timeZone });
        } catch { invalid("timeZone", "timeZone must be a recognized IANA zone"); }
    }
    if (Object.hasOwn(def, "parameters") && !isObject(def.parameters)) invalid("parameters", "parameters must be an object");
    const entries = Object.entries(def.parameters ?? {});
    if (entries.length > 20) invalid("parameters", "at most 20 parameters are allowed");
    const occupied = new Set(Object.keys(def.contextParams ?? {}).map(key => key.toLowerCase()));
    if (entries.length && occupied.has("asof")) invalid("parameters.asOf", "parameter name conflicts with another binding");
    occupied.add("asof");
    if (entries.length && occupied.has("asofseconds")) invalid("parameters.asOfSeconds", "parameter name conflicts with another binding");
    occupied.add("asofseconds");
    for (const [name, spec] of entries) {
        const path = "parameters." + name;
        if (!parameterName.test(name)) invalid(path, "invalid parameter name");
        if (!isObject(spec)) invalid(path, "a parameter specification is required");
        for (const key of [name, ...(spec.type === "period" ? periodSuffixes.map(s => name + s) : [])]) {
            if (occupied.has(key.toLowerCase())) invalid(path, "parameter name conflicts with another binding");
            occupied.add(key.toLowerCase());
        }
        if (!["text", "number", "date", "period"].includes(spec.type)) invalid(path + ".type", "type must be text, number, date or period");
        if (typeof spec.label !== "string" || !spec.label.trim() || spec.label.length > 100) invalid(path + ".label", "label must contain 1 to 100 characters");
        if (Object.hasOwn(spec, "required") && typeof spec.required !== "boolean") invalid(path + ".required", "required must be true or false");
        if (Object.hasOwn(spec, "choices")) {
            if (!Array.isArray(spec.choices)) invalid(path + ".choices", "choices must contain 1 to 200 entries");
            if (spec.type !== "text") invalid(path + ".choices", "choices require a text parameter");
            if (!spec.choices.length || spec.choices.length > 200) invalid(path + ".choices", "choices must contain 1 to 200 entries");
            const used = new Set();
            for (const [i, choice] of spec.choices.entries()) {
                if (typeof choice?.value !== "string" || !choice.value.length || choice.value.length > 200 || used.has(choice.value))
                    invalid(`${path}.choices[${i}].value`, "choice values must be unique strings of 1 to 200 characters");
                if (typeof choice.label !== "string" || !choice.label.trim()) invalid(`${path}.choices[${i}].label`, "a choice label is required");
                used.add(choice.value);
            }
        }
        if (!Object.hasOwn(spec, "default")) continue;
        const valid = spec.type === "text" ? typeof spec.default === "string" && spec.default.length <= 200
            : spec.type === "number" ? isDecimal(spec.default)
            : spec.type === "date" ? spec.default === "today" || validDay(spec.default) : periodDefaults.includes(spec.default);
        if (!valid) invalid(path + ".default", "invalid default for parameter type");
        if (spec.choices && !spec.choices.some(c => c.value === spec.default.trim())) invalid(path + ".default", "default must be one of the declared choices");
    }
    if (def.defaultState) {
        const defaults = def.defaultState;
        if (Object.hasOwn(defaults, "parameters") && !isObject(defaults.parameters)) invalid("defaultState.parameters", "parameters must be an object");
        if (Object.hasOwn(defaults, "asOf") && typeof defaults.asOf !== "string") invalid("defaultState.asOf", "asOf must be an ISO 8601 UTC instant ending in Z");
        try { resolveParameters({ ...defaults }, parameterSchema(def, now), true, now); }
        catch (error) {
            if (error instanceof DocumentValidationError) throw new Error(`Report '${def.name}': ${error.message}`);
            throw error;
        }
    }
}

/** Returns the civil date for an instant independently of the browser's display locale. */
function zonedDay(instant, timeZone) {
    return new Intl.DateTimeFormat("sv-SE", { timeZone, calendar: "iso8601", numberingSystem: "latn",
        year: "numeric", month: "2-digit", day: "2-digit" }).format(instant).padStart(10, "0");
}

/** Computes whole calendar months using UTC fields as civil dates, independent of local DST. */
function periodDefault(token, today) {
    const month = new Date(today.slice(0, 7) + "-01T00:00:00Z");
    if (token === "lastMonth") month.setUTCMonth(month.getUTCMonth() - 1);
    if (token === "lastQuarter") month.setUTCMonth(month.getUTCMonth() - month.getUTCMonth() % 3 - 3);
    const from = month.toISOString().slice(0, 10);
    month.setUTCMonth(month.getUTCMonth() + (token === "lastQuarter" ? 3 : 1), 0);
    return { from, to: month.toISOString().slice(0, 10) };
}

/** Builds date-dependent schema fields for this request, separately from cached column metadata. */
export function parameterSchema(definition, now = new Date()) {
    const timeZone = definition.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
    const today = zonedDay(now, timeZone);
    const parameters = Object.entries(definition.parameters ?? {}).map(([name, spec]) => ({
        name, type: spec.type, label: spec.label, required: spec.required ?? false,
        default: spec.default == null ? null : spec.type === "period" ? periodDefault(spec.default, today)
            : spec.type === "date" && spec.default === "today" ? today
            : spec.type === "text" ? spec.default.trim() || null : spec.default,
        choices: spec.choices?.map(({ value, label }) => ({ value, label })) ?? null,
    }));
    return { parameters, timeZone, today };
}

/** A UTC offset in milliseconds including historical, non-minute offsets. */
function zoneOffset(formatter, instant) {
    const offset = formatter.formatToParts(instant).find(part => part.type === "timeZoneName").value;
    if (offset === "GMT") return 0;
    const [, sign, hour, minute, second = 0] = /^GMT([+-])(\d\d):(\d\d)(?::(\d\d))?$/.exec(offset);
    return (sign === "-" ? -1 : 1) * (+hour * 3600 + +minute * 60 + +second) * 1000;
}

/** Chooses standard time at an ambiguous midnight and advances missing local times by 30 minutes. */
function midnight(day, timeZone) {
    const wall = Date.parse(day + "T00:00:00Z");
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" });
    const offsets = [...new Set([zoneOffset(formatter, wall - 86400000), zoneOffset(formatter, wall + 86400000)])];
    for (let local = wall; ; local += 1800000) {
        const candidates = offsets.map(offset => local - offset).filter(instant => instant + zoneOffset(formatter, instant) === local);
        if (candidates.length) return new Date(Math.max(Date.parse("0001-01-01T00:00:00Z"), ...candidates)).toISOString();
    }
}

/** Validates the civil day, clock time and optional fractional seconds before accepting a UTC cutoff. */
function cutoff(value, now, invalid) {
    const current = now.toISOString();
    if (value == null) return current;
    const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,7}))?Z$/.exec(value);
    if (!match || !validDay(match[1])) return invalid("asOf", "asOf must be an ISO 8601 UTC instant ending in Z");
    const candidate = value.slice(0, 19) + "." + (match[5] ?? "").padEnd(7, "0");
    const currentTicks = current.slice(0, -1) + "0000";
    if (candidate >= currentTicks) return current;
    return candidate.slice(0, 23) + candidate.slice(23).replace(/0+$/, "") + "Z";
}

/** Whole seconds since 1970-01-01 UTC, bound as a SQLite INTEGER like .NET's Int64. */
const unixSeconds = iso => BigInt(Math.floor(Date.parse(iso) / 1000));
const sqliteInstant = iso => iso.slice(0, -1).replace("T", " ").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

/** Mirrors .NET decimal's 96-bit coefficient and scale before choosing SQLite INTEGER or REAL. */
function sqliteNumber(value) {
    const input = new Big(rawNumberText(value) ?? String(value));
    const scale = Math.min(28, 28 - input.e);
    let number = input.round(scale, Big.roundHalfEven);
    if (scale > 0 && number.abs().times("1e" + scale).gt(decimalMax))
        number = input.round(scale - 1, Big.roundHalfEven);
    if (number.gte(int64Min) && number.lte(int64Max) && number.eq(number.round(0)))
        return BigInt(number.toFixed(0));
    return Number(number.toString());
}

/** Validates one submitted value and returns its normalized document representation. */
function parameterValue(spec, value, path, invalid) {
    if (value == null) return null;
    if (spec.type === "text") {
        if (typeof value !== "string" || value.length > 200) return invalid(path, "text must be a string of at most 200 characters");
        const text = value.trim();
        if (text && spec.choices && !spec.choices.some(c => c.value === text)) return invalid(path, "value must be one of the declared choices");
        return text || null;
    }
    if (spec.type === "number") return isDecimal(value) ? value : invalid(path, "number must be a JSON number in the decimal range");
    if (spec.type === "date") return validDay(value) ? value : invalid(path, "date must be in YYYY-MM-DD form");
    if (!isObject(value)) return invalid(path, "period must be an object with from and to dates");
    for (const key of Object.keys(value)) if (key !== "from" && key !== "to") invalid(path + "." + key, "unknown period field");
    for (const key of ["from", "to"]) {
        if (value[key] != null && !validDay(value[key])) invalid(path + "." + key, "date must be in YYYY-MM-DD form");
    }
    if ((value.from == null) !== (value.to == null)) invalid(path + (value.from == null ? ".from" : ".to"), "both period dates are required");
    if (!validDay(value.from) || !validDay(value.to)) return null;
    if (value.to < value.from) return invalid(path + ".to", "to must be on or after from");
    return { from: value.from, to: value.to };
}

/** Resolves defaults and named SQLite values; the cutoff remains transient in persisted documents. */
export function resolveParameters(document, schema, discovery = false, now = new Date()) {
    const { parameters, timeZone } = schema;
    const requested = document.parameters;
    if (requested != null && !isObject(requested)) throw new DocumentValidationError("parameters", "parameters must be an object");
    let error;
    let errorCount = 0;
    const invalid = (path, message) => {
        if (!error) error = new DocumentValidationError(path, message);
        else (error.validation[path] ??= []).push(message);
        errorCount++;
        return null;
    };
    const specs = new Map(parameters.map(spec => [spec.name.toLowerCase(), spec]));
    const submitted = new Map();
    for (const [name, value] of Object.entries(requested ?? {})) {
        const key = name.toLowerCase();
        if (!specs.has(key)) invalid("parameters." + name, "unknown report parameter");
        else if (submitted.has(key)) invalid("parameters." + name, "parameter name is duplicated ignoring case");
        else submitted.set(key, value);
    }
    const asOf = cutoff(document.asOf, now, invalid) ?? now.toISOString();
    const bindings = new Map();
    const resolved = {};
    for (const spec of parameters) {
        const key = spec.name.toLowerCase();
        const path = "parameters." + spec.name;
        const before = errorCount;
        const value = parameterValue(spec, submitted.has(key) ? submitted.get(key) : spec.default, path, invalid);
        if (value == null && spec.required && !discovery && before === errorCount) invalid(path, "a value is required");
        resolved[spec.name] = value;
        if (spec.type !== "period") {
            bindings.set(key, spec.type === "number" && value != null ? sqliteNumber(value) : value);
            continue;
        }
        const start = value && midnight(value.from, timeZone);
        let end = asOf;
        if (value && value.to !== "9999-12-31") {
            const after = new Date(value.to + "T00:00:00Z");
            after.setUTCDate(after.getUTCDate() + 1);
            const exclusive = midnight(after.toISOString().slice(0, 10), timeZone);
            if (Date.parse(exclusive) <= Date.parse(asOf)) end = exclusive;
        }
        bindings.set(key + "from", value?.from ?? null);
        bindings.set(key + "to", value?.to ?? null);
        bindings.set(key + "start", value && sqliteInstant(start));
        bindings.set(key + "end", value && sqliteInstant(end));
        bindings.set(key + "startseconds", value && unixSeconds(start));
        bindings.set(key + "endseconds", value && unixSeconds(end));
    }
    if (error) throw error;
    if (parameters.length || document.asOf != null) document.asOf = asOf;
    if (parameters.length) {
        document.parameters = resolved;
        bindings.set("asof", sqliteInstant(asOf));
        bindings.set("asofseconds", unixSeconds(asOf));
    }
    return bindings;
}

const sqlFragments = /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|(?<![\w@:$#])(?:[@:$][\w$#\u0080-\uffff]+|\?\d*)/g;

/** SQLite views cannot contain bindings. Only the metadata probe substitutes placeholders. */
export function metadataSql(sql) {
    return sql.replace(sqlFragments, token => "@:$?".includes(token[0]) ? "NULL" : token);
}

/** Applies REAL casts and keeps the implicit names used by consumers of nested SELECTs. */
function castBaseSql(sql, casts) {
    const lexemes = new RegExp(sqlFragments.source + "|[A-Za-z_][\\w$]*|\\S", "g");
    const tokens = [...sql.matchAll(lexemes)].filter(([s]) => !s.startsWith("--") && !s.startsWith("/*"));
    const referenced = new Set();
    for (const [i, [token]] of tokens.entries()) {
        if ('"[`'.includes(token[0]) || (token[0] === "'" && tokens[i - 1]?.[0] === ".")) {
            const quote = token.at(-1);
            referenced.add(token.slice(1, -1).replaceAll(quote + quote, quote).toUpperCase());
        }
    }
    const fields = [null];
    for (let i = 0; i <= tokens.length; i++) {
        const word = tokens[i]?.[0].toUpperCase() ?? "";
        const level = fields.length - 1;
        const start = fields[level];
        if (start != null && (word === "" || /^[,);]$/.test(word)
            || /^(FROM|WHERE|GROUP|HAVING|WINDOW|ORDER|LIMIT|UNION|INTERSECT|EXCEPT)$/.test(word))) {
            const first = tokens[start], last = tokens[i - 1];
            if (i > start) {
                const name = sql.slice(first.index, last.index + last[0].length);
                const bareParameter = i === start + 1 && casts.has(first.index);
                if (bareParameter || (referenced.has(name.toUpperCase()) && tokens.slice(start, i).some(t => casts.has(t.index)))) {
                    const expressionEnd = casts.get(last.index) ?? last[0];
                    casts.set(last.index, `${expressionEnd} AS "${name.replaceAll('"', '""')}"`);
                }
            }
            fields[level] = word === "," ? i + 1 : null;
        }
        if (word === "(") fields.push(null);
        else if (word === ")") fields.pop();
        else if (word === "SELECT") {
            fields[level] = /^(ALL|DISTINCT)$/i.test(tokens[i + 1]?.[0] ?? "") ? i + 2 : i + 1;
        }
    }
    return sql.replace(lexemes, (token, offset) => casts.get(offset) ?? (/^\?\d+$/.test(token) ? "NULL" : token));
}

/** Binds the base SQL. Discovery supplies its original column names before any numeric casts. */
export function boundBaseSql(sql, values, columns) {
    const bindings = [];
    const names = new Set();
    const casts = new Map();
    let querySql = sql.replace(sqlFragments, (token, offset) => {
        if (!"@:$?".includes(token[0])) return token;
        // The browser server has no provider for host context or numbered inputs.
        // A numbered placeholder must not refer to a positional slot in an outer expression.
        if (token[0] === "?" && token.length > 1) return "NULL";
        const value = "@:".includes(token[0]) ? values.get(token.slice(1).toLowerCase()) ?? null : null;
        if (token === "?" || !names.has(token)) {
            bindings.push(value);
            names.add(token);
        }
        // Exact integers bind as BigInt. sql.js would bind a fractional decimal that rounds
        // to an Int32 double as INTEGER, changing division and SQLite's storage class.
        if (columns && typeof value === "number" && value === (value | 0)) {
            casts.set(offset, `CAST(${token} AS REAL)`);
        }
        return token;
    });
    if (casts.size) {
        querySql = castBaseSql(sql, casts);
        let source = "ir_bound";
        const authored = sql.toLowerCase();
        while (authored.includes(source)) source += "_";
        const labels = columns.map(name => '"' + name.replace(/"/g, '""') + '"');
        querySql = `WITH ${source}(${labels.join(", ")}) AS (${querySql}) SELECT * FROM ${source}`;
    }
    return { querySql, bindings };
}
