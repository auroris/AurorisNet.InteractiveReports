// Named-table editors for Group By and Pivot. Each authors a named table
// containing the corresponding shape composable, while view switching changes only activeTable.
// Editing a spec preserves the table's later composables (per-view columns, labels, formats,
// computed, sorts, highlights); metrics keep their stable ids across edits when their column
// and function survive, so per-metric state never silently re-attaches elsewhere.

import { createRef, Fragment, h } from "preact";
import { mount } from "../../core/preact-mount.js";
import { visualizationBuilder } from "../builder/builder.js";
import { openDialog } from "../../core/dialog.js";
import {
    assignShapeMetricIds,
    createView,
    pruneRetiredMetrics,
    pruneRetiredPivotOutputs,
    removeTerminalComputedColumn,
    replaceComposable,
    terminalComposableLocation,
    resolveCreationBase,
    resolveView,
    sameColumn,
} from "../state.js";
import { shapeEditable, shapeInputColumns } from "../table.js";
import { AggregateRows, ColumnSelect, Field, FieldGroup, RowList } from "../components/fields.js";
import { colOptions } from "./parts.js";

/**
 * Open the configuration dialog for a non-grid view mode. Toolbar switches and the view chip both land
 * here.
 *
 * @param {object} w - The report controller whose named-table graph and dialogs will be used.
 * @param {'groupBy'|'pivot'|'chart'|'calendar'} mode - The shape editor to open.
 * @returns {void} No value.
 *
 * Side effects: resolves an editable target and opens the selected shape dialog or displays a resolution error.
 */
export function openViewDialog(w, mode) {
    if (mode === "groupBy") groupByDialog(w);
    else if (mode === "pivot") pivotDialog(w);
    else {
        const target = shapeTarget(w, mode);
        if (target) visualizationBuilder(w, mode, target);
    }
}

/**
 * Returns the localized name of a report view mode.
 *
 * @param {object} w - The report controller providing localization.
 * @param {string} mode - The canonical view mode.
 * @returns {string} The mode name.
 */
const modeName = (w, mode) => w.t(mode === "calendar" ? "calendar.label" : mode === "groupBy" ? "group.label" : `toolbar.${mode}`);

/**
 * Resolves the shape location and creation point edited by a view dialog.
 *
 * @param {object} w - The report controller containing the named-table graph and error surface.
 * @param {'groupBy'|'pivot'|'chart'|'calendar'} mode - The shape family being edited or created.
 * @returns {{location: object|null, baseTableId: string|null}|null} An existing shape location or unambiguous creation base; `null` after displaying an error.
 *
 * Side effects: may display an ambiguity, read-only, or unavailable-base error.
 */
function shapeTarget(w, mode) {
    const resolution = resolveView(w.doc, mode);
    if (resolution.status === "ambiguous") {
        w.showError(new Error(w.t("view.ambiguous", {
            mode: modeName(w, mode),
            tables: resolution.candidates.map(candidate => candidate.tableId).join(", "),
        })));
        return null;
    }
    if (resolution.candidate) {
        const location = mode === "calendar" ? terminalComposableLocation(w.doc, "calendar", resolution.candidate.tableId) : resolution.candidate.shapeLocation;
        if (!shapeEditable(location)) {
            w.showError(new Error(w.t("view.shapeReadOnly", {
                mode: modeName(w, mode),
                table: resolution.candidate.tableId,
            })));
            return null;
        }
        return {
            location,
            baseTableId: null,
        };
    }

    const base = resolveCreationBase(w.doc);
    if (base.status === "ambiguous") {
        w.showError(new Error(w.t("view.ambiguousBase", {
            tables: base.candidates.map(candidate => candidate.tableId).join(", "),
        })));
        return null;
    }
    if (!base.candidate) {
        w.showError(new Error(w.t("view.baseUnavailable")));
        return null;
    }
    return {
        location: null,
        baseTableId: base.candidate.tableId,
    };
}

/** Edits the ordered grouping or pivot dimensions using the shape's input columns. */
function DimensionRows({ w, legend, columns, initial, addLabel, max, onChange }) {
    const options = colOptions(w, { columns }).map(({ value: name, label }) => ({ name, label }));
    return h(FieldGroup, { label: legend },
        h(RowList, { w, initial: initial ?? [], addLabel, max, onChange,
            readRow: col => options.some(option => option.name === col) ? col : null,
            renderRow: (col, change) => h(Field, { row: true, label: addLabel },
                h(ColumnSelect, { columns: options, value: col ?? "", placeholder: w.t("common.select"), onChange: change })) }));
}

/**
 * Retired dimensions and metrics take dependent terminal-table state with them, using the same coarse rule as
 * deleting a computed column.
 *
 * @param {object} d - The report-state document whose retired table references are removed.
 * @param {string} tableId - The case-insensitive composable-table identifier.
 * @param {Array<string>} retiredMetricIds - The metric identifiers removed from the prior shape.
 * @param {Array<string>} retiredDims - The dimension identifiers removed from the prior shape.
 * @returns {void} No value.
 *
 * Side effects: mutates the supplied document by removing dependent references to retired outputs.
 */
function pruneRetiredTableState(d, tableId, retiredMetricIds, retiredDims) {
    pruneRetiredMetrics(d, tableId, retiredMetricIds);
    for (const dim of retiredDims) removeTerminalComputedColumn(d, dim, tableId);
}

/**
 * Opens the Group By editor for an existing shape or a new table derived from an unambiguous base.
 *
 * @param {object} w - The report controller containing the table graph, schema caches, metrics, and apply pipeline.
 * @returns {void} No value.
 *
 * Side effects: may display a target-resolution error or open a dialog; applying creates/replaces the shape, activates its table, prunes retired dependencies, and runs the report.
 */
export function groupByDialog(w) {
    const target = shapeTarget(w, "groupBy");
    if (!target) return;
    const shape = target.location?.composable ?? {};
    const inputColumns = shapeInputColumns(w, target.location, target.baseTableId);
    let dimensions, values;

    openDialog({
        owner: w,
        title: w.t("group.title"),
        width: "30rem",
        build: body => mount(w, body, h(Fragment, {},
            h(DimensionRows, { w, legend: w.t("group.by"), columns: inputColumns, initial: shape.by,
                addLabel: w.t("group.addColumn"), max: 3, onChange: next => { dimensions = next; } }),
            h(FieldGroup, { label: w.t("aggregate.values") },
                h(AggregateRows, { w, initial: shape.values, columns: inputColumns, onChange: next => { values = next; } })),
            h("p", { class: "ir-dialog-note" }, w.t("group.countNote")))),
        onApply: () => {
            const by = [...new Set(dimensions)];
            if (!by.length) throw new Error(w.t("group.pickColumn"));
            const { values: withIds, retired } = assignShapeMetricIds(
                w.doc,
                values,
                shape.values,
                inputColumns);
            const retiredDims = (shape.by ?? []).filter(old => !by.some(n => sameColumn(n, old)));
            return w.apply(d => {
                const replacement = { kind: "group", by, values: withIds };
                const location = target.location
                    ? replaceComposable(d, target.location, replacement)
                    : createView(d, "groupBy", replacement, target.baseTableId);
                d.activeTable = location.tableId;
                pruneRetiredTableState(d, location.tableId, retired, retiredDims);
            });
        },
    });
}

/**
 * Opens the Pivot editor for an existing shape or a new table derived from an unambiguous base.
 *
 * @param {object} w - The report controller containing the table graph, schema caches, metrics, and apply pipeline.
 * @returns {void} No value.
 *
 * Side effects: may display a target-resolution error or open a dialog; applying creates/replaces the shape, activates its table, prunes retired pivot outputs, and runs the report.
 */
export function pivotDialog(w) {
    const target = shapeTarget(w, "pivot");
    if (!target) return;
    const shape = target.location?.composable ?? {};
    const inputColumns = shapeInputColumns(w, target.location, target.baseTableId);

    let rows, cols, values;
    const totals = createRef();

    openDialog({
        owner: w,
        title: w.t("pivot.title"),
        width: "30rem",
        build: body => mount(w, body, h(Fragment, {},
            h(DimensionRows, { w, legend: w.t("pivot.rows"), columns: inputColumns, initial: shape.rows,
                addLabel: w.t("pivot.rowColumn"), max: 2, onChange: next => { rows = next; } }),
            h(DimensionRows, { w, legend: w.t("pivot.columns"), columns: inputColumns, initial: shape.cols,
                addLabel: w.t("common.column"), max: 2, onChange: next => { cols = next; } }),
            h(FieldGroup, { label: w.t("pivot.values") },
                h(AggregateRows, { w, initial: shape.values, columns: inputColumns, onChange: next => { values = next; } })),
            h("label", { class: "ir-checkline ir-gap-above" },
                h("input", { type: "checkbox", ref: totals, defaultChecked: shape.totals === true }), w.t("pivot.showTotals")),
            h("p", { class: "ir-dialog-note" }, w.t("pivot.countNote")))),
        onApply: () => {
            const rowNames = [...new Set(rows)];
            const colNames = [...new Set(cols)].filter(c => !rowNames.some(n => sameColumn(n, c)));
            if (!rowNames.length || !colNames.length)
                throw new Error(w.t("pivot.pickDimensions"));
            const { values: withIds, retired } = assignShapeMetricIds(
                w.doc,
                values,
                shape.values,
                inputColumns);
            return w.apply(d => {
                const replacement = { kind: "pivot", rows: rowNames, cols: colNames, values: withIds };
                if (totals.current.checked) replacement.totals = true;
                const location = target.location
                    ? replaceComposable(d, target.location, replacement)
                    : createView(d, "pivot", replacement, target.baseTableId);
                d.activeTable = location.tableId;
                pruneRetiredPivotOutputs(d, location.tableId, shape, replacement, retired);
            });
        },
    });
}
