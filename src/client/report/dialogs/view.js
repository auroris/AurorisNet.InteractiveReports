// Named-table editors for Group By and Pivot. Each authors a named table
// containing the corresponding shape composable, while view switching changes only activeTable.
// Editing a spec preserves the table's later composables (per-view columns, labels, formats,
// computed, sorts, highlights); metrics keep their stable ids across edits when their column
// and function survive, so per-metric state never silently re-attaches elsewhere.

import { el, labeled, sel } from "../../core/dom.js";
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
import {
    aggregateRowList,
    colOptions,
    fieldGroup,
    rowField,
    rowList,
} from "./parts.js";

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

/**
 * Builds an editable list of dimension-column selectors.
 *
 * @param {object} w - The report controller providing localization.
 * @param {Array<string>|null|undefined} initial - Existing ordered dimension names.
 * @param {{addLabel: string, max: number, columns: Array<object>}} options - Row label, maximum dimension count, and input columns.
 * @returns {{container: HTMLDivElement, list: object}} The row container and add/read controller.
 *
 * Side effects: creates detached repeatable-row controls and their handlers.
 */
function dimList(w, initial, { addLabel, max, columns }) {
    const container = el("div", {});
    const list = rowList(container, (initial ?? []).map(c => ({ col: c })), (row, item) => {
        const colSel = sel(colOptions(w, { none: w.t("common.select"), columns }), item?.col ?? "");
        row.append(rowField(addLabel, colSel));
        row._read = () => colSel.value || null;
    }, { addLabel, max, context: w });
    return { container, list };
}

/**
 * Builds an editable list of aggregate value selectors.
 *
 * @param {object} w - The report controller providing aggregate capabilities and localization.
 * @param {Array<object>|null|undefined} initial - Existing metric rules.
 * @param {Array<object>} columns - Columns available before the shape.
 * @returns {{container: HTMLDivElement, list: object}} The aggregate row container and add/read controller.
 */
function valueList(w, initial, columns) {
    return aggregateRowList(w, initial, { addLabel: w.t("common.value"), columns });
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
    const dims = dimList(w, shape.by, { addLabel: w.t("group.addColumn"), max: 3, columns: inputColumns });
    const values = valueList(w, shape.values, inputColumns);

    openDialog({
        owner: w,
        title: w.t("group.title"),
        width: "30rem",
        build: body => body.append(
            fieldGroup(w.t("group.by"), dims.container, dims.list.addButton),
            fieldGroup(w.t("aggregate.values"), values.container, values.list.addButton),
            el("p", { class: "ir-dialog-note" }, w.t("group.countNote"))),
        onApply: () => {
            const by = [...new Set(dims.list.read())];
            if (!by.length) throw new Error(w.t("group.pickColumn"));
            const { values: withIds, retired } = assignShapeMetricIds(
                w.doc,
                values.list.read(),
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

    const rows = dimList(w, shape.rows, { addLabel: w.t("pivot.rowColumn"), max: 2, columns: inputColumns });
    const cols = dimList(w, shape.cols, { addLabel: w.t("common.column"), max: 2, columns: inputColumns });
    const values = valueList(w, shape.values, inputColumns);
    const totalsInp = el("input", { type: "checkbox", checked: shape.totals === true });

    openDialog({
        owner: w,
        title: w.t("pivot.title"),
        width: "30rem",
        build: body => body.append(
            fieldGroup(w.t("pivot.rows"), rows.container, rows.list.addButton),
            fieldGroup(w.t("pivot.columns"), cols.container, cols.list.addButton),
            fieldGroup(w.t("pivot.values"), values.container, values.list.addButton),
            el("label", { class: "ir-checkline ir-gap-above" }, totalsInp, w.t("pivot.showTotals")),
            el("p", { class: "ir-dialog-note" }, w.t("pivot.countNote"))),
        onApply: () => {
            const rowNames = [...new Set(rows.list.read())];
            const colNames = [...new Set(cols.list.read())].filter(c => !rowNames.some(n => sameColumn(n, c)));
            if (!rowNames.length || !colNames.length)
                throw new Error(w.t("pivot.pickDimensions"));
            const { values: withIds, retired } = assignShapeMetricIds(
                w.doc,
                values.list.read(),
                shape.values,
                inputColumns);
            return w.apply(d => {
                const replacement = { kind: "pivot", rows: rowNames, cols: colNames, values: withIds };
                if (totalsInp.checked) replacement.totals = true;
                const location = target.location
                    ? replaceComposable(d, target.location, replacement)
                    : createView(d, "pivot", replacement, target.baseTableId);
                d.activeTable = location.tableId;
                pruneRetiredPivotOutputs(d, location.tableId, shape, replacement, retired);
            });
        },
    });
}
