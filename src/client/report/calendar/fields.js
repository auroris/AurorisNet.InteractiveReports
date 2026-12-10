import { h } from "preact";
import { formatDate } from "../../core/localization.js";
import { Field, ColumnSelect } from "../components/fields.js";
import { columnFilterable, columnSortable } from "../schema.js";

/** Edits the six authored roles and layout settings of a calendar. */
export function CalendarFields({ w, columns, value, onChange, validity }) {
    const dates = columns.filter(c => c.type === "date" && columnFilterable(w, c.name));
    const set = (field, next) => onChange({ ...value, [field]: next || undefined });
    const roles = [
        ["start", dates.filter(c => columnSortable(w, c.name)), true],
        ["end", dates], ["title", columns.filter(c => c.type !== "other"), true],
        ["category", columns.filter(c => ["text", "number", "bool"].includes(c.type))],
    ];
    return h("div", {}, roles.map(([key, options, required]) =>
        h(Field, { key, label: w.t("calendar." + key) },
            h(ColumnSelect, { columns: options, value: value[key], required, ...validity(key),
                placeholder: w.t(required ? "common.select" : "calendar.none"), onChange: next => set(key, next) }))),
    [["layout", ["month", "week", "list"]], ["weekStart", ["", "monday", "sunday"]]].map(([key, options]) =>
        h(Field, { key, label: w.t("calendar." + key) },
            h("select", { class: "ir-select", ...validity(key), value: value[key] ?? options[0],
                onChange: event => set(key, event.currentTarget.value) },
                options.map(option => h("option", { key: option, value: option }, option && key === "weekStart"
                    ? formatDate(w, new Date(Date.UTC(2026, 0, option === "monday" ? 5 : 4)), { weekday: "long", timeZone: "UTC" })
                    : w.t("calendar." + (option || "automatic"))))))));
}
