import { h } from "preact";
import { useId, useLayoutEffect, useRef, useState } from "preact/hooks";
import { parameterNumberText, parseParameterNumber } from "../../../shared/report-json.js";
import { parameters as styles } from "../../.generated/styles.js";
import { mount } from "../../core/preact-mount.js";
import { addDays, movePeriod } from "../calendar/layout.js";

const presets = ["thisMonth", "lastMonth", "lastQuarter"];

/** Returns the inclusive Gregorian dates for a preset relative to the report's civil today. */
export function periodPreset(today, preset) {
    const first = today.slice(0, 8) + "01";
    const month = Number(today.slice(5, 7));
    const offset = preset === "lastQuarter" ? -3 - (month - 1) % 3 : preset === "lastMonth" ? -1 : 0;
    const from = movePeriod(first, "month", offset);
    return { from, to: addDays(movePeriod(from, "month", preset === "lastQuarter" ? 3 : 1), -1) };
}

/** Sets the native fields from a resolved document, or from schema defaults for Reset. */
function fillFields(form, specs, values) {
    const supplied = new Map(Object.entries(values ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
    for (const spec of specs) {
        const key = spec.name.toLowerCase();
        const value = supplied.has(key) ? supplied.get(key) : spec.default;
        if (spec.type === "period") {
            form.elements.namedItem(spec.name + ".from").value = value?.from ?? "";
            form.elements.namedItem(spec.name + ".to").value = value?.to ?? "";
        } else {
            form.elements.namedItem(spec.name + ".value").value = spec.type === "number" ? parameterNumberText(value) : value ?? "";
        }
    }
}

/**
 * Formats the cutoff on the report zone's clock. With the server's offset at the cutoff, the shifted
 * instant is formatted as UTC, so the browser never needs to recognize the zone's name. Without it,
 * the zone goes to Intl, and a zone the browser rejects shows the cutoff in UTC, labeled UTC.
 */
export function cutoffParts(locale, cutoff, timeZone, offsetMinutes) {
    const options = { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" };
    const instant = new Date(cutoff);
    if (Number.isInteger(offsetMinutes))
        return { asOf: new Intl.DateTimeFormat(locale, options).format(new Date(instant.getTime() + offsetMinutes * 60000)), timeZone };
    try {
        return { asOf: new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(instant), timeZone };
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return { asOf: new Intl.DateTimeFormat(locale, options).format(instant), timeZone: "UTC" };
    }
}

/** Owns the parameter fields until the next accepted query replaces their values and cutoff. */
function ParameterBar({ w }) {
    const { parameters, today } = w.schema;
    const accepted = w.downloadOnly ? w.doc : w.lastResult?.document;
    const form = useRef(null);
    const errorId = useId();
    const [dirty, setDirty] = useState(false);
    const [error, setError] = useState(null);
    useLayoutEffect(() => {
        fillFields(form.current, parameters, accepted?.parameters ?? w.doc?.parameters);
        setDirty(false);
        setError(null);
    }, [w.schema, accepted]);

    const edit = () => { setDirty(true); setError(null); };
    const invalid = (control, key, label) => {
        setError({ name: control.name, message: w.t("parameters." + key, { label }) });
        control.focus();
    };
    const apply = () => {
        const controls = form.current.elements;
        const values = {};
        for (const spec of parameters) {
            if (spec.type === "period") {
                const from = controls.namedItem(spec.name + ".from"), to = controls.namedItem(spec.name + ".to");
                if (from.validity.badInput) return invalid(from, "invalid", spec.label);
                if (to.validity.badInput) return invalid(to, "invalid", spec.label);
                if (!from.value && (spec.required || to.value)) return invalid(from, "required", spec.label);
                if (!to.value && (spec.required || from.value)) return invalid(to, "required", spec.label);
                if (to.value < from.value) return invalid(to, "periodOrder", spec.label);
                values[spec.name] = from.value ? { from: from.value, to: to.value } : null;
            } else {
                const control = controls.namedItem(spec.name + ".value");
                const text = control.value.trim();
                if (control.validity.badInput) return invalid(control, "invalid", spec.label);
                if (!text && spec.required) return invalid(control, "required", spec.label);
                const value = spec.type === "number" ? parseParameterNumber(text) : text || null;
                if (Number.isNaN(value)) return invalid(control, "invalid", spec.label);
                values[spec.name] = value;
            }
        }
        setError(null);
        w.applyParameters(values);
    };
    const input = (name, label, required, type, choices) => {
        const props = { name, required, "aria-invalid": error?.name === name || undefined,
            "aria-describedby": error?.name === name ? errorId : undefined };
        return h("label", { class: styles.field, key: name }, h("span", { class: "ir-field-label" }, label),
            choices ? h("select", { ...props, class: "ir-select", onChange: edit },
                !required && h("option", { value: "" }, ""),
                choices.map(choice => h("option", { key: choice.value, value: choice.value }, choice.label)))
                : h("input", { ...props, class: "ir-input", type, step: type === "number" ? "any" : undefined,
                    maxLength: type === "text" ? 200 : undefined, onInput: edit }));
    };
    const field = spec => spec.type === "period"
        ? h("fieldset", { key: spec.name, class: styles.period }, h("legend", null, spec.label),
            h("div", { class: styles.periodFields },
                input(spec.name + ".from", w.t("parameters.from"), spec.required, "date"),
                input(spec.name + ".to", w.t("parameters.to"), spec.required, "date"),
                h("div", { class: styles.actions }, presets.map(preset =>
                    h("button", { type: "button", class: "ir-btn", key: preset, onClick: () => {
                        const range = periodPreset(today, preset);
                        form.current.elements.namedItem(spec.name + ".from").value = range.from;
                        form.current.elements.namedItem(spec.name + ".to").value = range.to;
                        edit();
                        apply();
                    } }, w.t("parameters." + preset))))))
        : input(spec.name + ".value", spec.label, spec.required, spec.type, spec.choices);
    const cutoff = accepted?.asOf;
    return h("form", { ref: form, class: styles.bar, part: "parameters", role: "group",
        "aria-label": w.t("parameters.label"), noValidate: true,
        onSubmit: event => { event.preventDefault(); apply(); },
        onKeyDown: event => {
            if (event.key === "Enter" && !event.isComposing && ["INPUT", "SELECT"].includes(event.target.tagName)) {
                event.preventDefault();
                apply();
            }
        },
    }, h("div", { class: styles.fields }, parameters.map(field),
        h("div", { class: styles.actions },
            h("button", { type: "submit", class: "ir-btn ir-btn-primary" }, w.t("common.apply")),
            h("button", { type: "button", class: "ir-btn", onClick: () => {
                fillFields(form.current, parameters);
                edit();
                apply();
            } }, w.t("menu.reset")))),
    h("div", { role: "status", class: styles.status }, dirty ? w.t("parameters.changed") : ""),
    error && h("p", { id: errorId, class: styles.error, role: "alert" }, error.message),
    cutoff && parameters.some(spec => spec.type === "period") && h("p", { class: styles.cutoff },
        w.t("parameters.cutoff", cutoffParts(w.locale, cutoff, w.schema.timeZone, w.downloadOnly ? null : w.lastResult?.asOfOffsetMinutes))));
}

/** Mounts or updates the parameter group above the toolbar when the schema declares reader inputs. */
export function renderParameters(w, container) {
    container.hidden = w.parameterSource != null || !w.schema?.parameters?.length;
    mount(w, container, container.hidden ? null : h(ParameterBar, { w }));
}
