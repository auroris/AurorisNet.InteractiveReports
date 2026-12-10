import { h } from "preact";

/** Labels a packaged dialog control. */
export function Field({ label, children }) {
    return h("label", { class: "ir-field" }, h("span", { class: "ir-field-label" }, label), children);
}

/** Selects a named schema column using its display label. */
export function ColumnSelect({ columns, value, onChange, placeholder, required }) {
    return h("select", { class: "ir-select", value: value ?? "", required,
        onChange: event => onChange(event.currentTarget.value) },
        h("option", { value: "" }, placeholder),
        columns.map(c => h("option", { key: c.name, value: c.name }, c.label ?? c.name)));
}
