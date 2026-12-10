import { h } from "preact";
import { formatDate } from "../../core/localization.js";
import { Field, ColumnSelect } from "../components/fields.js";
import { chartFnsFor } from "../schema.js";
import { dirOptions } from "../dialogs/parts.js";
import { fnLabel } from "../render/format.js";
import { sameColumn } from "../state.js";

/** Edits the chart fields supported by this gallery selection and its input columns. */
export function ChartFields({ w, columns, value, onChange, validity }) {
    const set = (key, next) => onChange({ ...value, [key]: next });
    const source = name => columns.find(c => sameColumn(c.name, name));
    const functions = name => {
        if (!name) return ["count"];
        const kind = source(name)?.type;
        return [...chartFnsFor(w, kind), ...(kind === "number" ? [""] : [])];
    };
    const choose = (key, label, selected, options, change = next => set(key, next)) =>
        h(Field, { label }, h("select", { class: "ir-select", value: selected, ...validity(key),
            onChange: event => change(event.currentTarget.value) }, options.map(([id, text]) => h("option", { key: id, value: id }, text))));
    const text = (key, label) => h(Field, { label }, h("input", { class: "ir-input", value: value[key], ...validity(key),
        placeholder: w.t("common.optional"), onInput: event => set(key, event.currentTarget.value) }));
    const allowed = functions(value.col);
    const fn = allowed.find(f => f.toLowerCase() === value.fn.toLowerCase()) ?? allowed[0];
    const isDate = source(value.label)?.type === "date";
    return h("div", {},
        h(Field, { label: w.t("common.label") }, h(ColumnSelect, { columns: columns.filter(c => c.type !== "other"),
            value: value.label, required: true, placeholder: w.t("common.select"), ...validity("label"), onChange: next => set("label", next) })),
        choose("fn", w.t("common.function"), fn, allowed.map(f => [f, f ? fnLabel(w, f) : w.t("chart.eachRow")])),
        h(Field, { label: w.t("common.column") }, h(ColumnSelect, { columns, value: value.col,
            placeholder: w.t("chart.rowCount"), ...validity("col"), onChange: col => {
                const options = functions(col);
                onChange({ ...value, col, fn: options.find(f => f.toLowerCase() === value.fn.toLowerCase()) ?? options[0] });
            } })),
        isDate && choose("bucket", w.t("chart.groupDatesBy"), value.bucket, ["", "day", "week", "month", "quarter", "year"]
            .map(unit => [unit, w.t("chart.bucketUnit", { unit: unit || "none" })])),
        isDate && value.bucket === "week" && choose("weekStart", w.t("calendar.weekStart"), value.weekStart || "monday",
            ["monday", "sunday"].map((id, i) => [id, formatDate(w, new Date(Date.UTC(2026, 0, 5 - i)), { weekday: "long", timeZone: "UTC" })])),
        h("details", {}, h("summary", {}, w.t("builder.more")),
            choose("sort.by", w.t("common.by"), value.sortBy, [["label", w.t("chart.sortByLabel")], ["value", w.t("chart.sortByValue")]], next => set("sortBy", next)),
            choose("sort.dir", w.t("common.direction"), value.dir, dirOptions(w).map(o => [o.value, o.label]), next => set("dir", next)),
            ["bar", "column"].includes(value.type) && choose("orientation", w.t("chart.orientation"), value.type,
                [["bar", w.t("chart.horizontal")], ["column", w.t("chart.vertical")]], next => set("type", next)),
            value.type !== "pie" && text("labelAxisTitle", w.t("chart.labelAxisTitle")),
            value.type !== "pie" && text("valueAxisTitle", w.t("chart.valueAxisTitle"))));
}
