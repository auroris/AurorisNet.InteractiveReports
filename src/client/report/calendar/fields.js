import { h } from "preact";
import { useState } from "preact/hooks";
import { openDialog } from "../../core/dialog.js";
import { mount } from "../../core/preact-mount.js";
import { Field, ColumnSelect } from "../components/fields.js";
import { columnFilterable, columnSortable } from "../schema.js";
import { createView, replaceComposable, resolveCreationBase, terminalComposableLocation } from "../state.js";
import { structuralTableColumns } from "../table.js";

/** Edits the six authored roles and layout settings of a calendar. */
export function CalendarFields({ w, columns, value, onChange }) {
    const dates = columns.filter(c => c.type === "date" && columnFilterable(w, c.name));
    const set = (field, next) => onChange({ ...value, [field]: next || undefined });
    const roles = [
        ["start", dates.filter(c => columnSortable(w, c.name)), true],
        ["end", dates], ["title", columns.filter(c => c.type !== "other"), true],
        ["category", columns.filter(c => ["text", "number", "bool"].includes(c.type))],
    ];
    return h("div", {}, roles.map(([key, options, required]) =>
        h(Field, { key, label: w.t("calendar." + key) },
            h(ColumnSelect, { columns: options, value: value[key], required,
                placeholder: w.t(required ? "common.select" : "calendar.none"), onChange: next => set(key, next) }))),
    [["layout", ["month", "week", "list"]], ["weekStart", ["", "monday", "sunday"]]].map(([key, options]) =>
        h(Field, { key, label: w.t("calendar." + key) },
            h("select", { class: "ir-select", value: value[key] ?? options[0],
                onChange: event => set(key, event.currentTarget.value) },
                options.map(option => h("option", { key: option, value: option }, w.t("calendar." + (option || "automatic"))))))));
}

/** Opens the calendar editor against the active calendar or its creation base. */
export function calendarDialog(w) {
    const location = terminalComposableLocation(w.doc, "calendar");
    const base = resolveCreationBase(w.doc);
    if (!location && !base.candidate) {
        w.showError(new Error(base.status === "ambiguous" ? w.t("view.ambiguousBase", {
            tables: base.candidates.map(candidate => candidate.tableId).join(", "),
        }) : w.t("view.baseUnavailable")));
        return;
    }
    const columns = structuralTableColumns(w, location?.tableId ?? base.candidate.tableId);
    let draft = { kind: "calendar", layout: "month", ...location?.composable };
    function Editor() {
        const [value, update] = useState(draft);
        return h(CalendarFields, { w, columns, value, onChange: next => { draft = next; update(next); } });
    }
    openDialog({ owner: w, title: w.t("calendar.label"),
        build: body => mount(w, body, h(Editor)),
        onApply: () => w.apply(doc => {
            if (location) replaceComposable(doc, location, draft);
            else createView(doc, "calendar", draft, base.candidate.tableId);
        }),
    });
}
