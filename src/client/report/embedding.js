// Public embedding configuration. Everything here is presentation or an untrusted
// initial query document; it never changes server authorization or a definition.
import { translate } from "../core/localization.js";
import { canonicalControlName } from "./schema.js";

/**
 * Returns the text for a result without rows: the host's `empty-message`, or the stock message.
 * A host that fills the attribute from an unset text field writes an empty value, which means no message of its own.
 *
 * @param {object} w - The report controller, or a display context derived from it.
 * @returns {string} The text every view shows in place of an empty result.
 */
export const emptyMessage = w => w.host?.getAttribute("empty-message") || translate(w, "grid.noData");

/**
 * Reads the host's `controls`: the names to show, each optionally written with a minus sign to hide it.
 *
 * @param {string|Array<string>|null|undefined} value - The attribute text or the property's array.
 * @returns {Array<string>|null} Canonical names without repeats, or `null` when the host sets no list.
 * @throws {TypeError} When the value is no list or holds an unknown name.
 */
export function controlList(value) {
    if (value == null) return null;
    const values = typeof value === "string" ? value.trim().split(/\s+/).filter(Boolean) : value;
    if (!Array.isArray(values)) throw new TypeError("controls must be a list of control names or null.");
    return [...new Set(values.map(name => {
        const hide = typeof name === "string" && name.trim().startsWith("-");
        const canonical = canonicalControlName(hide ? name.trim().slice(1) : name);
        if (!canonical) throw new TypeError(`Unknown report control: ${String(name)}`);
        return hide ? "-" + canonical : canonical;
    }))];
}

export function pageSize(value) {
    if (value == null) return null;
    if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value)))
        throw new TypeError("initial-page-size must be a positive safe integer.");
    return Number(value);
}

export function columnPresentation(value) {
    if (value == null) return null;
    if (typeof value !== "object" || Array.isArray(value)) throw new TypeError("columnPresentation must be an object.");
    const entries = Object.entries(value).map(([name, settings]) => {
        if (!name.trim() || !settings || typeof settings !== "object" || Array.isArray(settings))
            throw new TypeError("Each column requires a name and presentation settings.");
        const result = {};
        for (const [key, item] of Object.entries(settings)) {
            if (!["label", "helpText", "hideLabel"].includes(key)) throw new TypeError(`Unknown column presentation setting: ${key}`);
            if (item !== null && typeof item !== (key === "hideLabel" ? "boolean" : "string"))
                throw new TypeError(`Invalid column presentation setting: ${key}`);
            result[key] = item;
        }
        return [name, result];
    });
    if (new Set(entries.map(([name]) => name.toLowerCase())).size !== entries.length)
        throw new TypeError("Column names must be unique ignoring case.");
    return Object.fromEntries(entries);
}

export function linkSettings(value, edit = false) {
    if (value == null) return value;
    if (typeof value !== "object" || Array.isArray(value)) throw new TypeError("A link must be an object, null, or undefined.");
    const allowed = [edit ? "urlTemplate" : "url", "label", "target", "mode"];
    for (const [key, item] of Object.entries(value))
        if (!allowed.includes(key) || (item != null && typeof item !== "string")) throw new TypeError(`Invalid link setting: ${key}`);
    const copy = { ...value };
    if (copy.mode != null && !["navigate", "event"].includes(copy.mode)) throw new TypeError("Link mode must be navigate or event.");
    const url = edit ? copy.urlTemplate : copy.url;
    if ((edit || copy.mode !== "event") && !url?.trim()) throw new TypeError("A navigation URL is required.");
    if (url) {
        // A column name may contain spaces, so a placeholder may too, and its value is encoded into
        // the address. Outside a named placeholder a space is refused, and a control character or
        // a backslash is refused anywhere.
        const normalized = url.replace(/\{[^{}]*[^{}\s][^{}]*\}/g, "key");
        const parsed = new URL(normalized, "https://embedding.invalid/");
        if (!/^https?:$/.test(parsed.protocol) || /[\u0000-\u0020\\]/.test(normalized) || /[\u0000-\u001f\\]/.test(url))
            throw new TypeError("Component links must be relative or HTTP(S) URLs without control characters.");
    }
    if (edit && !/\{[^{}]+\}/.test(url)) throw new TypeError("An edit link must contain a column placeholder.");
    if (!edit && /[{}]/.test(url ?? "")) throw new TypeError("A create link cannot contain column placeholders.");
    return copy;
}

export function presentColumn(w, column) {
    const entry = Object.entries(w._columnPresentation ?? {}).find(([key]) => key.toLowerCase() === column.name.toLowerCase())?.[1];
    return entry?.label != null ? { ...column, label: entry.label } : column;
}

export function validateEditProjection(w) {
    const override = w._editLink;
    if (!override) return;
    const declared = new Set([...(w.schema?.editLink?.urlTemplate ?? "").matchAll(/\{([^{}]+)\}/g)].map(match => match[1].toLowerCase()));
    for (const match of override.urlTemplate.matchAll(/\{([^{}]+)\}/g))
        if (!declared.has(match[1].toLowerCase()))
            throw new TypeError(`Edit column '${match[1]}' must be declared by the report's server editLink so it remains available when hidden.`);
}
