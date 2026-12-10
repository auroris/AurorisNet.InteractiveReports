import { h } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { formatDate } from "../../core/localization.js";
import { dirOptions, Field, ColumnSelect, FieldGroup } from "../components/fields.js";
import { chartFnsFor } from "../schema.js";
import { fnLabel } from "../render/format.js";
import { sameColumn } from "../state.js";
import { editableMetrics, isPie, isPointChart } from "./draft.js";

/** Edits the chart fields supported by this gallery selection and its input columns. */
export function ChartFields({ w, columns, value, onChange, validity }) {
    const set = (key, next) => onChange({ ...value, [key]: next });
    const source = name => columns.find(c => sameColumn(c.name, name));
    const pie = isPie(value.type);
    const point = isPointChart(value.type), kpi = value.type === "kpi";
    const raw = point && !value.label;
    const metrics = editableMetrics(value, columns);
    const root = useRef(null), focusRow = useRef(null);
    useLayoutEffect(() => {
        if (focusRow.current !== null) {
            root.current.querySelectorAll("fieldset")[focusRow.current]?.querySelector("select")?.focus();
            focusRow.current = null;
        }
    }, [metrics.length]);
    const series = sameColumn(value.series, value.label) ? "" : value.series;
    const grouped = kpi || (point ? !!value.label : !pie && (!!series || metrics.length > 1));
    const functions = name => {
        if (!name) return ["count"];
        const kind = source(name)?.type;
        return [...chartFnsFor(w, kind), ...(!grouped && kind === "number" ? [""] : [])];
    };
    const choose = (key, label, selected, options, change = next => set(key, next)) =>
        h(Field, { label }, h("select", { class: "ir-select", value: selected, ...validity(key),
            onChange: event => change(event.currentTarget.value) }, options.map(([id, text]) => h("option", { key: id, value: id }, text))));
    const text = (key, label) => h(Field, { label }, h("input", { class: "ir-input", value: value[key], ...validity(key),
        placeholder: w.t("common.optional"), onInput: event => set(key, event.currentTarget.value) }));
    const isDate = source(value.label)?.type === "date";
    const eligible = columns.filter(c => c.type !== "other");
    const metricFields = (metric, i) => {
        const allowed = functions(metric.col);
        const fn = allowed.find(f => f.toLowerCase() === metric.fn?.toLowerCase()) ?? (grouped && !metric.fn ? "count" : allowed[0]);
        const change = (col, fn) => {
            const values = [...value.values];
            while (values.length <= i) values.push({ key: "point-" + values.length, col: "", fn: "count" });
            values[i] = { ...values[i], col, fn: raw ? values[i].fn : fn };
            set("values", values);
        };
        return h(FieldGroup, { key: metric.id ?? metric.key ?? i, label: point ? w.t(["builder.x", "builder.y", "builder.size"][i]) : w.t("builder.value", { index: i + 1 }) },
            !raw && choose(`values[${i}].fn`, w.t("common.function"), fn,
                allowed.map(f => [f, f ? fnLabel(w, f) : w.t("chart.eachRow")]), next => change(metric.col, next)),
            h(Field, { label: w.t("common.column") }, h(ColumnSelect, { columns: raw ? columns.filter(c => c.type === "number") : columns, value: metric.col, required: raw,
                placeholder: w.t(raw ? "common.select" : "chart.rowCount"), ...validity(`values[${i}].col`), onChange: col => {
                    const options = functions(col);
                    change(col, options.find(f => f.toLowerCase() === fn?.toLowerCase()) ?? options[0]);
                } })),
            !point && metrics.length > 1 && h("button", { type: "button", class: "ir-btn", onClick: () => {
                focusRow.current = Math.min(i, metrics.length - 2);
                set("values", value.values.filter((_, j) => j !== i));
            } }, w.t("builder.removeValue", { index: i + 1 })));
    };
    return h("div", { ref: root },
        !kpi && h(Field, { label: w.t("common.label") }, h(ColumnSelect, { columns: eligible,
            value: value.label, required: !point, placeholder: w.t(point ? "builder.none" : "common.select"), ...validity("label"), onChange: label =>
                onChange({ ...value, label, series: !pie && sameColumn(label, value.series) ? "" : value.series }) })),
        !kpi && !pie && (point || metrics.length === 1) && h(Field, { label: w.t("builder.series") }, h(ColumnSelect, {
            columns: eligible.filter(c => !sameColumn(c.name, value.label)), value: series, placeholder: w.t("builder.none"),
            ...validity("series"), onChange: next => set("series", next) })),
        metrics.map(metricFields),
        !point && !pie && (kpi || !series) && metrics.length < 8 && h("button", { type: "button", class: "ir-btn",
            onClick: () => {
                focusRow.current = metrics.length;
                const key = Math.max(0, ...value.values.map(row => typeof row.key === "number" ? row.key : 0)) + 1;
                onChange({ ...value, series: kpi ? value.series : "", values: [...value.values, { key, col: "", fn: "count" }] });
            } }, w.t("builder.addValue")),
        ["column", "bar", "area"].includes(value.type) && choose("stack", w.t("builder.stack"), value.stack,
            [["none", w.t("builder.none")], ["stacked", w.t("builder.stacked")]]),
        !kpi && !point && isDate && choose("bucket", w.t("chart.groupDatesBy"), value.bucket, ["", "day", "week", "month", "quarter", "year"]
            .map(unit => [unit, w.t("chart.bucketUnit", { unit: unit || "none" })])),
        !kpi && !point && isDate && value.bucket === "week" && choose("weekStart", w.t("calendar.weekStart"), value.weekStart || "monday",
            ["monday", "sunday"].map((id, i) => [id, formatDate(w, new Date(Date.UTC(2026, 0, 5 - i)), { weekday: "long", timeZone: "UTC" })])),
        !kpi && h("details", {}, h("summary", {}, w.t("builder.more")),
            !point && choose("sort.by", w.t("common.by"), grouped ? "label" : value.sortBy, [["label", w.t("chart.sortByLabel")], ...(!grouped ? [["value", w.t("chart.sortByValue")]] : [])], next => set("sortBy", next)),
            !point && choose("sort.dir", w.t("common.direction"), value.dir, dirOptions(w).map(o => [o.value, o.label]), next => set("dir", next)),
            ["bar", "column"].includes(value.type) && choose("orientation", w.t("chart.orientation"), value.type,
                [["bar", w.t("chart.horizontal")], ["column", w.t("chart.vertical")]], next => set("type", next)),
            !pie && text("labelAxisTitle", w.t(point ? "builder.xAxisTitle" : "chart.labelAxisTitle")),
            !pie && text("valueAxisTitle", w.t(point ? "builder.yAxisTitle" : "chart.valueAxisTitle"))));
}
