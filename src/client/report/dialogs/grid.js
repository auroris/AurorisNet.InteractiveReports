// Table-shaping dialogs: sort order, control breaks, and aggregate rows. Every operation follows
// the same active terminal-table context. (Page size is a submenu, not a dialog; see page-size.js.)

import { Fragment, h } from "preact";
import { mount } from "../../core/preact-mount.js";
import { openDialog } from "../../core/dialog.js";
import { tableContext } from "../table.js";
import { AggregateRows, ColumnSelect, DirectionSelect, Field, NullsSelect, RowList } from "../components/fields.js";
import { colOptions } from "./parts.js";

/** Builds the choices shared by sort and break, including the computed-column marker. */
const sortChoices = (w, ctx) => colOptions(w, { columns: ctx.sortColumns }).map(({ value: name, label }) => ({ name, label }));

/**
 * Opens the active table's ordered multi-column sort editor.
 *
 * @param {object} w - The report controller whose active table supplies sort columns and existing terms.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; applying it replaces the active table's sort terms and runs the report.
 */
export function sortDialog(w) {
    const ctx = tableContext(w);
    const columns = sortChoices(w, ctx);
    let sorts;
    openDialog({
        owner: w,
        title: w.t("sort.title"),
        width: "38rem",
        build: body => mount(w, body, h(Fragment, {},
            h(RowList, { w, initial: ctx.node(w.doc, "sort")?.sorts ?? [], addLabel: w.t("sort.add"), max: 6,
                onChange: next => { sorts = next; },
                readRow: item => columns.some(c => c.name === item?.col)
                    ? { col: item.col, dir: item.dir ?? "asc", ...(item.nulls ? { nulls: item.nulls } : {}) } : null,
                renderRow: (item, change) => [
                    h(Field, { row: true, label: w.t("common.column") },
                        h(ColumnSelect, { columns, value: item?.col ?? "", placeholder: w.t("common.select"),
                            onChange: col => change({ ...item, col }) })),
                    h(DirectionSelect, { w, value: item?.dir, onChange: dir => change({ ...item, dir }) }),
                    h(NullsSelect, { w, value: item?.nulls, onChange: nulls => change({ ...item, nulls }) }),
                ] }),
            h("p", { class: "ir-dialog-note" }, w.t("sort.breakFirst")))),
        onApply: () => w.apply(d => ctx.edit(d, "sort", node => { node.sorts = sorts; })),
    });
}

/**
 * Opens the active table's ordered control-break column editor.
 *
 * @param {object} w - The report controller whose active table supplies sortable columns and existing breaks.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; applying it stores unique break columns and runs the report.
 */
export function breakDialog(w) {
    const ctx = tableContext(w);
    const columns = sortChoices(w, ctx);
    let breaks;
    openDialog({
        owner: w,
        title: w.t("break.title"),
        width: "24rem",
        build: body => mount(w, body, h(Fragment, {},
            h(RowList, { w, initial: ctx.node(w.doc, "break")?.breaks ?? [], addLabel: w.t("break.addColumn"), max: 3,
                onChange: next => { breaks = next; }, readRow: col => columns.some(c => c.name === col) ? col : null,
                renderRow: (col, change) => h(Field, { row: true, label: w.t("common.column") },
                    h(ColumnSelect, { columns, value: col ?? "", placeholder: w.t("common.select"), onChange: change })) }),
            h("p", { class: "ir-dialog-note" }, w.t("break.note")))),
        onApply: () => w.apply(d => ctx.edit(d, "break", node => { node.breaks = [...new Set(breaks)]; })),
    });
}

/**
 * Opens the active table's footer-aggregate editor.
 *
 * @param {object} w - The report controller whose active table supplies result columns and existing aggregate rules.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; applying it replaces footer aggregates and runs the report.
 */
export function aggregateDialog(w) {
    const ctx = tableContext(w);
    let aggregates;
    openDialog({
        owner: w,
        title: w.t("aggregate.title"),
        width: "28rem",
        build: body => mount(w, body, h(Fragment, {},
            h(AggregateRows, { w, initial: ctx.node(w.doc, "aggregate")?.aggregates, columns: ctx.columns,
                addLabel: w.t("aggregate.title"), onChange: next => { aggregates = next; } }),
            h("p", { class: "ir-dialog-note" }, w.t("aggregate.note")))),
        onApply: () => w.apply(d => ctx.edit(d, "aggregate", node => { node.aggregates = aggregates; })),
    });
}
