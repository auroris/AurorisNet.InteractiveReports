// JSON transport for decimal report parameters and the documents that carry them.
import Big from "big.js";

const decimalToken = Symbol.for("AurorisNet.InteractiveReports.decimalToken");
const jsonNumber = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** Reads independently bundled fallback tokens without treating arbitrary object properties as JSON. */
function fallbackNumberText(value) {
    if (!value || typeof value !== "object" || !Object.hasOwn(value, decimalToken)) return undefined;
    const { value: token, enumerable } = Object.getOwnPropertyDescriptor(value, decimalToken);
    if (enumerable || typeof token !== "string" || !jsonNumber.test(token) || !Object.isFrozen(value)) return undefined;
    try {
        if (Number.prototype.valueOf.call(value) === Number(token)) return token;
    } catch { /* An ordinary object does not have the boxed Number's internal value. */ }
    return undefined;
}

/** Returns a retained wire token, or undefined for an ordinary JavaScript value. */
export const rawNumberText = value => JSON.isRawJSON?.(value) ? value.rawJSON : fallbackNumberText(value);
const losesPrecision = token => token !== String(Number(token))
    && (!Number.isFinite(Number(token)) || !new Big(token).eq(String(Number(token))));

/** Uses the native JSON representation when possible and remembers the exact token on Node 20. */
function exactNumber(token) {
    if (JSON.rawJSON) return JSON.rawJSON(token);
    const number = Object(Number(token));
    Object.defineProperty(number, decimalToken, { value: token });
    return Object.freeze(number);
}

/** Reads native input spellings such as .5 and 001.5 without rounding a significant digit. */
export function parseParameterNumber(text) {
    let token = String(text ?? "").trim();
    if (!token) return null;
    if (!jsonNumber.test(token)) {
        try { token = new Big(token.replace(/^\+/, "")).toString(); }
        catch { return NaN; }
    }
    return losesPrecision(token) ? exactNumber(token) : Number(token);
}

/** Returns a numeric parameter's input text, or an empty string for other JSON values. */
export function parameterNumberText(value) {
    const raw = rawNumberText(value);
    if (raw !== undefined) return jsonNumber.test(raw) ? raw : "";
    return Number.isFinite(value) ? String(value) : "";
}

/** Compares ordinary and retained numeric values by decimal value, including exponent spellings. */
export function equalParameterNumbers(left, right) {
    const a = parameterNumberText(left), b = parameterNumberText(right);
    return a !== "" && b !== "" && (a === b || new Big(a).eq(b));
}

// Quoted JSON tokens include any following field separator, so keys are never transformed.
const jsonTokens = /"(?:\\.|[^"\\])*"(?:\s*:)?|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g;

/** Preserves the exact decimal wire representation on runtimes that predate JSON.rawJSON. */
export function stringifyReportJson(value, space) {
    if (JSON.rawJSON) return JSON.stringify(value, (key, item) => {
        const token = fallbackNumberText(item);
        return token === undefined ? item : JSON.rawJSON(token);
    }, space);
    const json = JSON.stringify(value, (key, item) => {
        const number = rawNumberText(item);
        if (number !== undefined && jsonNumber.test(number)) return "\0" + number;
        return typeof item === "string" && item.startsWith("\0") ? "\0" + item : item;
    }, space);
    return json?.replace(jsonTokens, token => {
        if (!token.startsWith('"\\u0000') || token.endsWith(":")) return token;
        const contents = JSON.parse(token).slice(1);
        return contents.startsWith("\0") ? JSON.stringify(contents) : contents;
    });
}

/** Retains exact numeric parameter tokens where a JSON number would otherwise round before validation or saving. */
export function parseReportJson(text) {
    return readReportJson(text, false);
}

/** Copies report data with JSON serialization semantics, retaining existing exact values wherever they occur. */
export function cloneReportJson(value) {
    const text = stringifyReportJson(value);
    return text === undefined ? undefined : readReportJson(text, true);
}

/** Wire reads preserve only declared numeric defaults and parameter fields. Copies may contain a token at their root. */
function readReportJson(text, cloning) {
    // Documents with ordinary short numbers need only the native parser. Any loss of a
    // significant decimal digit requires a long mantissa or an exponent.
    if (!/\d[\d.]{14,}|[eE][+-]?\d/.test(text)) return JSON.parse(text);
    if (!JSON.rawJSON) {
        // Older runtimes expose no token source to the reviver. Keep valid JSON string values
        // that begin with NUL distinct from numeric tokens carried through the second parse.
        const parsed = JSON.parse(text);
        let hasPreciseNumber = false;
        text = text.replace(jsonTokens, token => {
            if (token[0] === '"') return token.startsWith('"\\u0000') && !token.endsWith(":") ? '"\\u0000' + token.slice(1) : token;
            if (!losesPrecision(token)) return token;
            hasPreciseNumber = true;
            return JSON.stringify("\0" + token);
        });
        if (!hasPreciseNumber) return parsed;
    }
    const numerics = new WeakMap();
    return JSON.parse(text, function (key, value, context) {
        let token;
        if (JSON.rawJSON && typeof value === "number" && losesPrecision(context.source)) token = context.source;
        else if (!JSON.rawJSON && typeof value === "string" && value.startsWith("\0")) {
            if (value.startsWith("\0\0")) return value.slice(1);
            token = value.slice(1);
            value = Number(token);
        }
        if (token !== undefined) {
            const raw = exactNumber(token);
            if (cloning) return raw;
            if (!numerics.has(this)) numerics.set(this, new Map());
            numerics.get(this).set(key, raw);
        }
        if (key === "parameters" && value && typeof value === "object") {
            for (const [name, raw] of numerics.get(value) ?? []) value[name] = raw;
            for (const spec of Object.values(value)) {
                const raw = numerics.get(spec)?.get("default");
                if (spec?.type === "number" && raw !== undefined) spec.default = raw;
            }
        }
        return value;
    });
}
