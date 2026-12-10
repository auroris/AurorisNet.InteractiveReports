import { h } from "preact";
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "preact/hooks";
import { expressionIdentifier } from "../state.js";
import { expressionFunctions, fnsFor, pickable, typeOf } from "../schema.js";
import { fnLabel } from "../render/format.js";

/**
 * Builds localized ascending and descending choices.
 *
 * @param {object} w - The report controller providing localization.
 * @returns {Array<{value: string, label: string}>} Sort-direction options in ascending-first order.
 */
export const dirOptions = w => [
    { value: "asc", label: w.t("sort.ascending") },
    { value: "desc", label: w.t("sort.descending") },
];
/**
 * Builds localized provider-default, nulls-first, and nulls-last choices.
 *
 * @param {object} w - The report controller providing localization.
 * @returns {Array<{value: string, label: string}>} Null-ordering options with the empty protocol token first.
 */
const nullsOptions = w => [
    { value: "", label: w.t("sort.nullDefault") },
    { value: "first", label: w.t("sort.nullFirst") },
    { value: "last", label: w.t("sort.nullLast") },
];

/** Returns the display choices for a column field, including the computed-column marker. */
export const pickerColumns = (w, columns) => (columns ?? pickable(w)).map(c => ({
    name: c.name, label: c.computed ? `ƒ ${c.label}` : c.label,
}));

/** Labels a packaged dialog control, optionally in a compact repeatable row. */
export function Field({ label, row, children }) {
    return h("label", { class: row ? "ir-row-field" : "ir-field" }, h("span", { class: "ir-field-label" }, label), children);
}

/** Selects a named schema column using its display label. */
export function ColumnSelect({ columns, value, onChange, placeholder, required, "aria-label": ariaLabel, "aria-invalid": invalid, "aria-describedby": describedBy }) {
    return h("select", { class: "ir-select", value: value ?? (placeholder == null ? columns[0]?.name : ""), required, "aria-label": ariaLabel,
        "aria-invalid": invalid, "aria-describedby": describedBy,
        onChange: event => onChange(event.currentTarget.value) },
        placeholder != null && h("option", { value: "" }, placeholder),
        columns.map(c => h("option", { key: c.name, value: c.name }, c.label ?? c.name)));
}

/** Shows the provider's default null ordering and its two explicit alternatives. */
export function NullsSelect({ w, value = "", onChange }) {
    return h(Field, { row: true, label: w.t("sort.nullSorting") },
        h("select", { class: "ir-select", value, onChange: event => onChange(event.currentTarget.value) },
            nullsOptions(w).map(option => h("option", { key: option.value, value: option.value }, option.label))));
}

/** Selects the sort direction shared by table and chart editors. */
export function DirectionSelect({ w, value = "asc", onChange }) {
    return h(Field, { row: true, label: w.t("common.direction") },
        h("select", { class: "ir-select", value, onChange: event => onChange(event.currentTarget.value) },
            dirOptions(w).map(option => h("option", { key: option.value, value: option.value }, option.label))));
}

/** Groups related controls under a native fieldset legend. */
export function FieldGroup({ label, children }) {
    return h("fieldset", { class: "ir-fieldset" }, h("legend", { class: "ir-field-label" }, label), children);
}

/** Keeps the last chosen color in its native input while the associated setting is off. */
export function ColorPick({ w, label, value, fallback, onChange }) {
    const input = useRef(null);
    useLayoutEffect(() => { if (value) input.current.value = value; }, [value]);
    return h("div", { class: "ir-color-pick" },
        h("label", { class: "ir-checkline" },
            h("input", { type: "checkbox", checked: !!value,
                onChange: event => onChange(event.currentTarget.checked ? input.current.value : null) }), label),
        h("input", { ref: input, type: "color", class: "ir-color", defaultValue: fallback,
            "aria-label": w.t("columns.colorAria", { label }),
            onInput: event => { if (value) onChange(event.currentTarget.value); } }));
}

/** Edits a repeatable set of rows and emits only their populated values in display order. */
export function RowList({ w, initial = [], renderRow, readRow = value => value, onChange, addLabel = w.t("common.add"), max }) {
    const nextId = useRef(0);
    const [rows, setRows] = useState(() => (initial.length ? initial : [null])
        .filter((_, index) => !max || index < max)
        .map(value => ({ id: nextId.current++, value })));
    const draft = useRef(rows);
    const publish = items => onChange(items.map(row => readRow(row.value)).filter(value => value != null));
    useLayoutEffect(() => { publish(draft.current); }, []);
    const change = edit => {
        const next = edit(draft.current);
        draft.current = next;
        setRows(next);
        publish(next);
    };
    return h("div", {}, rows.map(({ id, value }) => h("div", { key: id, class: "ir-dlgrow" },
        renderRow(value, next => change(items => items.map(row => row.id === id ? { id, value: next } : row))),
        h("button", { type: "button", class: "ir-btn ir-row-x", title: w.t("common.remove"), "aria-label": w.t("common.removeRow"),
            onClick: () => change(items => items.filter(row => row.id !== id)) }, "×"))),
    h("button", { type: "button", class: "ir-btn ir-add-row", onClick: () => {
        if (!max || draft.current.length < max) change(items => [...items, { id: nextId.current++, value: null }]);
    } }, "+ " + addLabel));
}

/** Reads capabilities for a selected terminal column, falling back to its input schema type. */
function functionsForColumn(w, col, columns) {
    if (!col) return [];
    const selected = columns?.find(c => c.name.toLowerCase() === col.toLowerCase());
    return fnsFor(w, selected?.type ?? typeOf(w, col));
}

/** Keeps the selected function when available and uses the first allowed function otherwise. */
export function FunctionSelect({ w, col, columns, value = "", onChange }) {
    const choices = functionsForColumn(w, col, columns);
    const selected = choices.includes(value) ? value : choices[0] ?? "";
    useLayoutEffect(() => { if (value !== selected) onChange(selected); }, [selected, value]);
    return h(Field, { row: true, label: w.t("common.function") },
        h("select", { class: "ir-select", value: selected, onChange: event => onChange(event.currentTarget.value) },
            choices.map(fn => h("option", { key: fn, value: fn }, fnLabel(w, fn)))));
}

/** Edits the aggregate function/column pairs shared by grid and grouped views. */
export function AggregateRows({ w, initial, columns, onChange, addLabel = w.t("common.value") }) {
    const options = pickerColumns(w, columns);
    const initialRows = (initial ?? []).map(item => options.some(option => option.name === item?.col) ? item : null);
    return h(RowList, { w, initial: initialRows, addLabel, onChange,
        readRow: item => item?.col && item.fn ? item : null,
        renderRow: (item, change) => {
            const col = item?.col ?? "", fn = item?.fn ?? "";
            return [
                h(FunctionSelect, { w, col, columns, value: fn, onChange: next => change({ col, fn: next }) }),
                h("span", { class: "ir-row-of", "aria-hidden": "true" }, w.t("common.of")),
                h(Field, { row: true, label: w.t("common.column") },
                    h(ColumnSelect, { columns: options, value: col, placeholder: w.t("common.select"), onChange: next => {
                        const allowed = functionsForColumn(w, next, columns);
                        change({ col: next, fn: allowed.includes(fn) ? fn : allowed[0] ?? "" });
                    } })),
            ];
        } });
}

/** Edits expression text and exposes the existing Apply and value-picker operations to the dialog. */
export function ExpressionEditor({ w, value = "", onChange, editorRef, placeholder, result, columns }) {
    const area = useRef(null);
    useImperativeHandle(editorRef, () => ({
        read() {
            const text = area.current.value.trim();
            if (!text) throw new Error(w.t(result === "predicate" ? "expression.enterCondition" : "expression.enterExpression"));
            return text;
        },
        set(text) {
            const input = area.current;
            input.value = String(text ?? "");
            onChange(input.value);
            input.focus();
            input.setSelectionRange(input.value.length, input.value.length);
        },
    }), [w, result, onChange]);
    const token = (label, text) => h("button", { key: text, type: "button", class: "ir-token", onClick: () => {
        const input = area.current;
        input.setRangeText(text, input.selectionStart, input.selectionEnd, "end");
        onChange(input.value);
        input.focus();
    } }, label);
    const palette = (key, buttons) => h("div", { class: "ir-token-group" },
        h("span", { class: "ir-field-label" }, w.t("expression." + key)), h("div", {}, buttons));
    return h("div", { class: "ir-condition" },
        h(Field, { label: w.t("expression.expression") }, h("textarea", { ref: area, class: "ir-textarea",
            rows: result === "predicate" ? 4 : 3, spellcheck: false, placeholder, required: true, value,
            onInput: event => onChange(event.currentTarget.value) })),
        palette("columns", (columns ?? pickable(w)).map(c => token(c.label, expressionIdentifier(c.name)))),
        palette("functions", expressionFunctions(w).map(fn => token(fn, fn + "("))),
        palette("conditions", [
            result === "value" && token("CASE WHEN … END", "CASE WHEN  THEN  ELSE  END"),
            token("=", " = "), token("≠", " <> "), token("<", " < "), token("≤", " <= "),
            token(">", " > "), token("≥", " >= "), token("AND", " AND "), token("OR", " OR "),
            token("NOT", "NOT "), token("BETWEEN", " BETWEEN  AND "), token("IS NULL", " IS NULL"),
            token("IS NOT NULL", " IS NOT NULL"),
        ]),
        h("p", { class: "ir-dialog-note" }, w.t(result === "predicate" ? "expression.predicateNote" : "expression.valueNote")));
}
