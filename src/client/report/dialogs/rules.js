// Expression-rule dialogs for the server's composable table algebra: filters (predicates over
// rows), computed columns (values per row), and highlights
// (predicate driving row/cell styling). Every rule edits the exact terminal composable owned by
// the active table.

import { createRef, Fragment, h } from "preact";
import { useState } from "preact/hooks";
import { rules as classes } from "../../.generated/styles.js";
import { mount } from "../../core/preact-mount.js";
import { openDialog } from "../../core/dialog.js";
import { tableContext } from "../table.js";
import {
    composableLocations,
    nextFreeId,
    nextSyntheticColumnId,
    normalizedHighlightRules,
} from "../state.js";
import { ColorPick, ColumnSelect, ExpressionEditor, Field } from "../components/fields.js";
import { colOptions, expressionColumnToken } from "./parts.js";
import { lovDialog, valueFilterExpression } from "../lov.js";

/**
 * Returns the normalized kind of a composable operation.
 *
 * @param {object|null|undefined} composable - The composable whose kind token will be normalized.
 * @returns {string} The normalized composable kind.
 */
const kindOf = composable => String(composable?.kind ?? "").trim().toLowerCase();

// Invariant: highlight declarations in every repeated node owned by the active table form one
// priority set. Earlier nodes may be read-only in the packaged editor, but their ids and
// explicit/implicit precedence still reserve authoring space.
/**
 * Returns highlight rules authored by the active table with their mutation locations.
 *
 * @param {object} doc - The report state whose active table ownership will be inspected.
 * @returns {Array<object>} Highlight rule objects across all nodes owned by the active table, in storage order.
 */
const ownedHighlights = doc => composableLocations(doc)
    .filter(location => location.owned && kindOf(location.composable) === "highlight")
    .flatMap(location => location.composable?.highlights ?? []);

/** Builds named choices with the existing display marker for computed columns. */
const pickerColumns = (w, columns) => colOptions(w, { columns }).map(({ value: name, label }) => ({ name, label }));

/** The expression palette and, for a predicate, its current-table value picker. */
function RuleExpression({ w, editor, initial = "", columns, initialColumn, placeholder, result }) {
    const [value, setValue] = useState(initial);
    const [column, setColumn] = useState(initialColumn ?? columns[0]?.name ?? "");
    return h(Fragment, {},
        result === "predicate" && h(Field, { label: w.t("lov.column") },
            h("div", { class: classes.picker },
                h(ColumnSelect, { columns: pickerColumns(w, columns), value: column, onChange: setColumn }),
                h("button", { class: "ir-btn", type: "button", disabled: !column,
                    onClick: () => lovDialog(w, column, {
                        onPick: (picked, source, details) => editor.current?.set(valueFilterExpression(source, picked, details)),
                    }) }, w.t("lov.choose")))),
        h(ExpressionEditor, { w, columns, editorRef: editor, result, placeholder, value, onChange: setValue }));
}

/**
 * Opens an add or edit dialog for one active-table filter expression.
 *
 * @param {object} w - The report controller whose active table, expression capabilities, and apply pipeline are used.
 * @param {{editIndex?: number, col?: string}} [options={}] - Existing rule index or an optional column used to seed a new expression.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; applying it inserts or replaces a filter and runs the report.
 */
export function filterDialog(w, { editIndex, col } = {}) {
    const ctx = tableContext(w);
    const existing = editIndex !== undefined ? ctx.node(w.doc, "filter")?.filters?.[editIndex] : undefined;
    const editor = createRef();
    const columns = ctx.filterColumns ?? ctx.columns;
    const initialColumn = columns.find(column => column.name.toLowerCase() === col?.toLowerCase())?.name;

    openDialog({
        owner: w,
        title: w.t(editIndex !== undefined ? "filter.editTitle" : "filter.addTitle"),
        width: "30rem",
        build: body => mount(w, body, h(RuleExpression, { w, editor, columns, initialColumn, result: "predicate",
            initial: existing?.expr ?? (col ? `${expressionColumnToken(col)} = ` : ""),
            placeholder: w.t("expression.filterPlaceholder") })),
        onApply: () => {
            const rule = { expr: editor.current.read(), enabled: existing?.enabled ?? true };
            return w.apply(d => {
                ctx.edit(d, "filter", node => {
                    node.filters ??= [];
                    if (editIndex !== undefined) node.filters[editIndex] = rule;
                    else node.filters.push(rule);
                });
            });
        },
    });
}

/**
 * Opens an add or edit dialog for one computed column and allocates a stable synthetic id for new rules.
 *
 * @param {object} w - The report controller whose active output columns and expression capabilities are used.
 * @param {number|undefined} editIndex - The zero-based rule index to edit; `undefined` creates a new rule.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; applying it inserts or replaces a computed rule and runs the report.
 */
export function computeDialog(w, editIndex) {
    const ctx = tableContext(w);
    const existing = editIndex !== undefined ? ctx.node(w.doc, "compute")?.computed?.[editIndex] : undefined;
    const computeColumns = existing?.id
        ? ctx.computeTokens.filter(column =>
            column.name.toLowerCase() !== String(existing.id).toLowerCase())
        : ctx.computeTokens;
    const heading = createRef();
    const editor = createRef();

    openDialog({
        owner: w,
        title: w.t(editIndex !== undefined ? "compute.editTitle" : "compute.title"),
        width: "36rem",
        build: body => mount(w, body, h(Fragment, {},
            h(Field, { label: w.t("columns.heading") },
                h("input", { ref: heading, class: "ir-input", type: "text", defaultValue: existing?.label ?? "",
                    placeholder: w.t("compute.headingPlaceholder") })),
            h(RuleExpression, { w, editor, columns: computeColumns, initial: existing?.expr,
                result: "value", placeholder: w.t("expression.gridValuePlaceholder") }))),
        onApply: () => {
            const expr = editor.current.read();
            const id = existing?.id ?? nextSyntheticColumnId(
                w.doc,
                [...(w.schema?.columns ?? []), ...(ctx.columns ?? [])]);
            const rule = {
                id,
                label: heading.current.value.trim() || id,
                expr,
                enabled: existing?.enabled ?? true,
            };
            return w.apply(d => {
                ctx.edit(d, "compute", node => {
                    node.computed ??= [];
                    if (editIndex !== undefined) node.computed[editIndex] = rule;
                    else node.computed.push(rule);
                });
            });
        },
    });
}

/**
 * Opens an add or edit dialog for a sequenced row or cell highlight rule.
 *
 * @param {object} w - The report controller whose active columns, owned highlights, and apply pipeline are used.
 * @param {number|undefined} editIndex - The zero-based rule index to edit; `undefined` creates a new rule.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; applying it validates name and colors, then inserts or replaces a highlight and runs the report.
 */
export function highlightDialog(w, editIndex) {
    const ctx = tableContext(w);
    const existing = editIndex !== undefined ? ctx.node(w.doc, "highlight")?.highlights?.[editIndex] : undefined;
    const rules = ownedHighlights(w.doc);
    const ids = new Set(rules
        .map(rule => String(rule?.id ?? "").trim().toLowerCase())
        .filter(Boolean));
    const freshId = nextFreeId(ids, "h");
    const id = existing?.id ?? freshId;
    const normalized = normalizedHighlightRules(rules);
    const nextSequence = Math.max(0, ...normalized.map(entry => entry.sequence)) + 10;
    const existingSequence = normalized.find(entry => entry.rule === existing)?.sequence;
    const nameInput = createRef(), sequenceInput = createRef(), editor = createRef();
    const columns = pickerColumns(w, ctx.columns);
    let draft = {
        scope: existing?.scope ?? "row",
        col: columns.find(c => c.name === (existing?.col ?? columns[0]?.name))?.name ?? "",
        bg: existing ? existing.style?.bg ?? null : "#fff3cd",
        fg: existing?.style?.fg ?? null,
    };

    /** Edits the highlight target and colors independently of the committed document. */
    function HighlightFields() {
        const [value, setValue] = useState(draft);
        const change = (key, next) => {
            draft = { ...draft, [key]: next };
            setValue(draft);
        };
        return h(Fragment, {},
            h(Field, { label: w.t("common.name") },
                h("input", { class: "ir-input", type: "text", ref: nameInput, required: true,
                    defaultValue: existing?.name ?? existing?.id ?? w.t("highlight.defaultName", { number: freshId.slice(1) }),
                    placeholder: w.t("highlight.namePlaceholder") })),
            h(Field, { label: w.t("common.sequence") },
                h("input", { class: "ir-input", type: "number", ref: sequenceInput, min: 1, step: 1, required: true,
                    defaultValue: existing?.sequence ?? existingSequence ?? nextSequence })),
            h("p", { class: "ir-dialog-note" }, w.t("highlight.sequenceNote")),
            h(Field, { label: w.t("highlight.applyTo") },
                h("select", { class: "ir-select", value: value.scope, onChange: event => change("scope", event.currentTarget.value) },
                    h("option", { value: "row" }, w.t("highlight.row")), h("option", { value: "cell" }, w.t("highlight.cell")))),
            value.scope === "cell" && h(Field, { label: w.t("highlight.column") },
                h(ColumnSelect, { columns, value: value.col, onChange: next => change("col", next) })),
            h("div", { class: "ir-field-label ir-gap-above" }, w.t("highlight.when")),
            h(RuleExpression, { w, editor, columns: ctx.columns, initial: existing?.expr,
                result: "predicate", placeholder: w.t("expression.gridHighlightPlaceholder") }),
            h("div", { class: "ir-colors" },
                h(ColorPick, { w, label: w.t("common.background"), fallback: "#fff3cd", value: value.bg, onChange: next => change("bg", next) }),
                h(ColorPick, { w, label: w.t("columns.textColor"), fallback: "#9f1239", value: value.fg, onChange: next => change("fg", next) })));
    }

    openDialog({
        owner: w,
        title: w.t(editIndex !== undefined ? "highlight.editTitle" : "highlight.title"),
        width: "30rem",
        build: body => mount(w, body, h(HighlightFields)),
        onApply: () => {
            const expr = editor.current.read();
            const name = nameInput.current.value.trim();
            if (!name) throw new Error(w.t("highlight.enterName"));
            const sequence = Number(sequenceInput.current.value);
            const { scope, col, bg, fg } = draft;
            if (!bg && !fg) throw new Error(w.t("highlight.pickColor"));
            const rule = {
                id,
                name,
                sequence,
                enabled: existing?.enabled ?? true,
                scope,
                expr,
            };
            if (scope === "cell") rule.col = col;
            rule.style = {};
            if (bg) rule.style.bg = bg;
            if (fg) rule.style.fg = fg;
            return w.apply(d => {
                ctx.edit(d, "highlight", node => {
                    node.highlights ??= [];
                    if (editIndex !== undefined) node.highlights[editIndex] = rule;
                    else node.highlights.push(rule);
                });
            });
        },
    });
}
