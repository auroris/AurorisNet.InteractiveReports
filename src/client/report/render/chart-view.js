// Accessible chart-view composition: a described canvas region plus a "View chart data"
// table of the same dataset. The Chart.js pixels themselves come from the lazily loaded chart
// bundle the widget hands in.

import { el } from "../../core/dom.js";
import { resolveLocale, translate } from "../../core/localization.js";
import { columnSortable, labelOf } from "../schema.js";
import { activeShapeLocation, composedLabels, lookupValue, sameColumn, tableEntry } from "../state.js";
import { applyMask, fnLabel, formatValue, hasFraction } from "./format.js";
import { formatForColumn } from "./column-renderers.js";
import { fillBuckets, formatBucketLabel } from "./chart-buckets.js";

/**
 * Resolves the active chart's label and metric roles against the returned result columns.
 *
 * @param {object} w - The report controller containing active state and the latest result contract.
 * @returns {[object, object]|null} The distinct label and metric columns, or `null` when either role is missing.
 */
export function chartResultColumns(w) {
    const view = activeShapeLocation(w.doc, "chart")?.composable ?? {};
    const columns = w.lastResult?.columns ?? [];
    const find = name => columns.find(column =>
        column.name.toLowerCase() === String(name ?? "").toLowerCase());
    const label = find(view.label);
    const metric = find(view.values?.[0]?.id);
    return label && metric && label !== metric ? [label, metric] : null;
}

/**
 * Determines whether the active result and schema can render the selected chart view.
 *
 * @param {object} w - The report controller to inspect.
 * @returns {boolean} Whether both required chart result columns are available.
 */
export const canRenderChart = w => chartResultColumns(w) !== null;

/**
 * Builds the chart's human name, such as "Sum of Amount by Status," for the view chip and accessible
 * description.
 *
 * @param {object} w - The report controller providing schema labels and localization.
 * @param {object} view - The active chart view definition to summarize.
 * @returns {string} The chart summary.
 */
export function chartSummary(w, view) {
    return translate(w, "chart.by", { value: metricLabel(w, view), label: labelOf(w, view.label) });
}

/** Resolves the metric's own heading before describing the aggregation and its source column. */
function metricLabel(w, view) {
    const metric = view.values[0];
    const label = lookupValue(composedLabels(w.doc).output, metric.id);
    if (label) return label;
    if (!metric.fn) return labelOf(w, metric.col);
    return metric.col
        ? translate(w, "aggregate.ofColumn", { function: fnLabel(w, metric.fn), column: labelOf(w, metric.col) })
        : fnLabel(w, metric.fn);
}

/** Breaks and explicit table sorts take precedence over chart ordering. Stale columns are ignored. */
function bucketSortBy(w, view) {
    const table = tableEntry(w.doc, w.doc.activeTable)?.table;
    const columns = w.lastResult.availableColumns ?? table?.schema ?? w.lastResult.columns;
    const sortable = name => columns.some(col => sameColumn(col.name, name)) && columnSortable(w, name);
    const nodes = table?.composables ?? [];
    const breaks = nodes.flatMap(node => node.kind.trim().toLowerCase() === "break" ? node.breaks ?? [] : []);
    const sorts = nodes.flatMap(node => node.kind.trim().toLowerCase() === "sort" ? node.sorts ?? [] : []);
    const primary = breaks.find(sortable) ?? sorts.find(sort => sortable(sort.col))?.col;
    return primary ? (sameColumn(primary, view.label) ? "label" : "value") : view.sort?.by?.toLowerCase() ?? "label";
}

/**
 * Renders a described canvas plus a "View chart data" disclosure holding the
 * same label/value dataset as a real table. Returns the Chart.js instance via the lazily loaded
 * chart module, or returns null when pixels cannot or should not be drawn.
 *
 * @param {object} w - The report controller containing state, schema, localization, and the latest result.
 * @param {Element} container - The chart-view region whose children will be replaced.
 * @param {{renderChart: Function}} chartModule - The lazily loaded Chart.js adapter.
 * @param {Function|null} [onPreviewPoints] - Reports the displayed point count when drawing a passive dialog preview.
 * @returns {object|null} The live chart instance, or `null` for empty, invalid, or canvas-less results.
 *
 * Side effects: replaces the chart region and may initialize Chart.js on a new canvas.
 */
export function renderChartView(w, container, chartModule, onPreviewPoints = null) {
    const preview = onPreviewPoints !== null;
    const result = w.lastResult;
    const view = activeShapeLocation(w.doc, "chart")?.composable ?? {};
    if (!result?.rows.length) {
        onPreviewPoints?.(0);
        container.replaceChildren(el("div", { class: "ir-chart-empty" }, translate(w, "grid.noData")));
        return null;
    }

    const chartColumns = chartResultColumns(w);
    if (!chartColumns) {
        onPreviewPoints?.(0);
        container.replaceChildren();
        return null;
    }
    const [labelCol, valueCol] = chartColumns;
    const labelFormat = formatForColumn(w, labelCol);
    const valueFormat = formatForColumn(w, valueCol);
    const locale = resolveLocale(w);
    const raw = result.rows.map(row => ({ label: row[labelCol.name], value: row[valueCol.name] }));
    const limit = w.schema?.limits?.maxChartPoints ?? 1000;
    const { points, reason } = view.bucket
        ? fillBuckets(raw, view.bucket, view.weekStart, view.values[0].fn, limit, bucketSortBy(w, view))
        : { points: raw };
    const labels = points.map(({ label }) => {
        if (label == null) return translate(w, "chart.blank");
        if (view.bucket)
            return applyMask(label, labelCol.type, labelFormat?.mask, w) ?? formatBucketLabel(view.bucket, label, locale);
        return formatValue(label, labelCol.type, hasFraction(label), labelFormat?.mask, w);
    });
    const values = points.map(({ value }) => {
        if (value === null || value === undefined) return null;
        // Protocol contract: chart.js ultimately needs an IEEE-754 coordinate. Conversion
        // happens only at that pixel boundary; the response and accessible data table stay
        // exact.
        const coordinate = Number(value);
        return Number.isFinite(coordinate) ? coordinate : null;
    });
    const decimal = points.some(({ value }) => hasFraction(value));
    // Invariant: one canonical display string per point, shared by the data table and the
    // chart's tooltips. Exact values and masks never pass through the lossy coordinate.
    const displayValues = points.map(({ value }) => {
        if (value === null || value === undefined) return null;
        return formatValue(value, valueCol.type, decimal, valueFormat?.mask, w);
    });

    onPreviewPoints?.(points.length);
    const heading = metricLabel(w, view);

    const description = translate(w, "chart.description", {
        type: ["bar", "line", "area", "pie"].includes(view.type) ? view.type : "other",
        summary: chartSummary(w, view),
        count: labels.length,
    });
    const canvas = el("canvas", { class: "ir-chart-canvas", role: "img", "aria-label": description });
    const table = !preview && el("table", { class: "ir-table ir-chart-table" },
        el("thead", {}, el("tr", {},
            el("th", { scope: "col" }, labelOf(w, labelCol.name)),
            el("th", { scope: "col", class: "ir-num" }, heading))),
        el("tbody", {}, ...labels.map((label, i) => el("tr", {},
            el("td", {}, label),
            el("td", { class: "ir-num" }, displayValues[i] ?? "")))));

    container.replaceChildren(
        el("div", { class: "ir-chart-region" }, canvas),
        ...(reason === "limit" ? [el("p", { class: "ir-dialog-note" }, translate(w, "chart.gapLimit", { limit }))] : []),
        ...(!preview ? [el("details", { class: "ir-chart-data" },
            el("summary", {}, translate(w, "chart.viewData")),
            el("div", { class: "ir-tablewrap" }, table))] : []));

    // Invariant: no 2d context (headless/print environments): the description and data table
    // still stand on their own; only the pixels are skipped.
    if (!canvas.getContext?.("2d")) return null;
    if (preview) {
        const bounds = canvas.parentElement.getBoundingClientRect();
        canvas.width = Math.max(1, Math.round(bounds.width));
        canvas.height = Math.max(1, Math.round(bounds.height));
    }

    return chartModule.renderChart(canvas, {
        type: view.type,
        preview,
        horizontal: view.orientation === "horizontal",
        labels,
        values,
        displayValues,
        metricLabel: heading,
        labelAxisTitle: view.labelAxisTitle ?? null,
        valueAxisTitle: view.valueAxisTitle ?? null,
        locale,
    });
}
