// Accessible chart-view composition: a described canvas region plus a "View chart data"
// table of the same dataset. The Chart.js pixels themselves come from the lazily loaded chart
// bundle the widget hands in.

import { el } from "../../core/dom.js";
import { resolveLocale, translate } from "../../core/localization.js";
import { columnSortable, labelOf } from "../schema.js";
import { activeShapeLocation, composedLabels, lookupValue, sameColumn, tableEntry } from "../state.js";
import { applyMask, fnLabel, formatValue, hasFraction, parseReportNumber } from "./format.js";
import { formatForColumn } from "./column-renderers.js";
import { emptyBucketValue, fillBuckets, formatBucketLabel } from "./chart-buckets.js";

/**
 * Resolves the active chart's label, optional series, and metric roles against the returned result columns.
 *
 * @param {object} w - The report controller containing active state and the latest result contract.
 * @returns {object[]|null} The result columns in role order, or `null` when a role is missing.
 */
export function chartResultColumns(w) {
    const view = activeShapeLocation(w.doc, "chart")?.composable ?? {};
    const columns = w.lastResult?.columns ?? [];
    const find = name => columns.find(column =>
        column.name.toLowerCase() === String(name ?? "").toLowerCase());
    const roles = [view.label, ...(view.series ? [view.series] : []), ...(view.values ?? []).map(metric => metric.id)].map(find);
    return roles.length > 1 && roles.every(Boolean) && new Set(roles).size === roles.length ? roles : null;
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
    const list = new Intl.ListFormat(resolveLocale(w));
    const headings = view.values.map(metric => metricLabel(w, metric));
    if (!view.label) return list.format(headings);
    const groups = [view.label, ...(view.series ? [view.series] : [])].map(name => labelOf(w, name));
    return translate(w, "chart.by", { value: list.format(headings), label: list.format(groups) });
}

/** Resolves the metric's own heading before describing the aggregation and its source column. */
function metricLabel(w, metric) {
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

// Each chart surface remembers at most the configured series limit for its current view and series role.
const palettes = new WeakMap();

/** Keeps sorted series' initial palette slots when filtering, recycling slots of absent series at capacity. */
function paletteSlots(surface, view, series, keys, limit) {
    let history = palettes.get(surface);
    if (!history || history.view !== view || history.series !== series) {
        history = { view, series, slots: new Map() };
        palettes.set(surface, history);
    }
    const slots = history.slots;
    const visible = new Set(keys);
    for (const key of keys) {
        if (slots.has(key)) continue;
        if (slots.size >= limit) {
            const absent = [...slots.keys()].find(old => !visible.has(old));
            slots.delete(absent);
        }
        const used = new Set(slots.values());
        let slot = 0;
        while (used.has(slot)) slot++;
        slots.set(key, slot);
    }
    return slots;
}

/** Preserves each row for ordinary charts and indexes a series matrix by unformatted protocol values. */
function chartRows(w, surface, view, label, series, metrics) {
    const rows = w.lastResult.rows;
    if (!series) return {
        points: rows.map(row => ({ label: row[label.name], row })),
        datasets: metrics.map((col, i) => ({ col, fn: view.values[i].fn, label: metricLabel(w, view.values[i]), slot: i })),
    };
    // The same SQL number can use a JSON number or an exact decimal string on the wire.
    const keyFor = (value, col) => {
        if (col.type !== "number") return value;
        const exact = Number.isInteger(value) && !Number.isSafeInteger(value) ? BigInt(value).toString() : value;
        return parseReportNumber(exact)?.toString() ?? value;
    };
    const groups = new Map(), keys = new Set();
    for (const row of rows) {
        const category = row[label.name], value = row[series.name];
        const groupKey = keyFor(category, label), key = keyFor(value, series);
        if (!groups.has(groupKey)) groups.set(groupKey, { label: groupKey, group: new Map() });
        groups.get(groupKey).group.set(key, row);
        keys.add(key);
    }
    const sorted = [...keys].sort((a, b) => {
        if (a == null || b == null) return a == null ? -1 : 1;
        if (series.type === "number") {
            const left = parseReportNumber(a), right = parseReportNumber(b);
            if (left && right) return left.cmp(right);
            if (left || right) return left ? -1 : 1;
        }
        return a < b ? -1 : a > b ? 1 : 0;
    });
    const slots = paletteSlots(surface, w.doc.activeTable, series.name, sorted, w.schema?.limits?.maxChartSeries ?? 12);
    const mask = formatForColumn(w, series)?.mask;
    return {
        points: [...groups.values()],
        datasets: sorted.map(key => ({ key, col: metrics[0], fn: view.values[0].fn, slot: slots.get(key),
            label: key == null ? translate(w, "chart.blank") : formatValue(key, series.type, hasFraction(key), mask, w) })),
    };
}

/** Fills dates within each series' observed range, committing the synthetic pairs only when all fit. */
function fillSeriesBuckets(raw, view, limit, count, sortBy) {
    const original = { points: raw.points, count };
    if (sortBy !== "label") return original;
    const added = [];
    for (const { key, fn, col } of raw.datasets) {
        const present = raw.points.filter(point => point.group.has(key));
        const budget = present.length + limit - count - added.length;
        const fill = fillBuckets(present, view.bucket, view.weekStart, fn, budget);
        if (fill.reason) return { ...original, reason: fill.reason };
        for (const point of fill.points) {
            if (!point.group) added.push({ day: point.label, key, row: { [col.name]: point.value } });
        }
    }
    if (!added.length) return original;
    const dated = new Map(raw.points.filter(p => p.label != null).map(p => [p.label.slice(0, 10), p]));
    const dates = [...dated.keys()];
    const direction = dates[0] > dates.at(-1) ? -1 : 1;
    for (const { day, key, row } of added) {
        if (!dated.has(day)) dated.set(day, { label: day, group: new Map() });
        dated.get(day).group.set(key, row);
    }
    const points = [...dated].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0) * direction).map(([, point]) => point);
    const blank = raw.points.find(p => p.label == null);
    if (blank) {
        if (raw.points[0] === blank) points.unshift(blank);
        else points.push(blank);
    }
    return { points, count: count + added.length };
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
    const [labelCol, ...rest] = chartColumns;
    const series = view.series ? rest.shift() : null;
    const surface = preview ? container.closest('[role="dialog"]') ?? container : container;
    const raw = chartRows(w, surface, view, labelCol, series, rest);
    const labelFormat = formatForColumn(w, labelCol);
    const locale = resolveLocale(w);
    const limit = w.schema?.limits?.maxChartPoints ?? 1000;
    let filled = raw;
    if (view.bucket) {
        const sortBy = bucketSortBy(w, view);
        filled = series ? fillSeriesBuckets(raw, view, limit, result.rows.length, sortBy)
            : fillBuckets(raw.points, view.bucket, view.weekStart, view.values[0].fn, limit, sortBy);
    }
    const { points, reason } = filled;
    const labels = points.map(({ label }) => {
        if (label == null) return translate(w, "chart.blank");
        if (view.bucket)
            return applyMask(label, labelCol.type, labelFormat?.mask, w) ?? formatBucketLabel(view.bucket, label, locale);
        return formatValue(label, labelCol.type, hasFraction(label), labelFormat?.mask, w);
    });
    const datasets = raw.datasets.map(({ key, col, fn, label, slot }) => {
        const values = points.map(point => {
            if (point.row) return point.row[col.name];
            if (point.group) return point.group.get(key)?.[col.name];
            return emptyBucketValue(fn);
        });
        const mask = formatForColumn(w, col)?.mask;
        const decimal = values.some(hasFraction);
        return { label, slot,
            // Only pixel coordinates lose precision. Tables and tooltips share the exact formatted value.
            values: values.map(value => value != null && Number.isFinite(Number(value)) ? Number(value) : null),
            displayValues: values.map(value => value == null ? null : formatValue(value, col.type, decimal, mask, w)) };
    });
    const count = series ? filled.count ?? result.rows.length : points.length * datasets.length;
    onPreviewPoints?.(count);
    const type = view.type.toLowerCase();
    const description = translate(w, "chart.description", {
        type: type === "pie" && view.hole ? "donut" : type, summary: chartSummary(w, view), count,
    });
    const canvas = el("canvas", { class: "ir-chart-canvas", role: "img", "aria-label": description });
    const table = !preview && el("table", { class: "ir-table ir-chart-table" },
        el("thead", {}, el("tr", {},
            el("th", { scope: "col" }, labelOf(w, labelCol.name)),
            ...datasets.map(dataset => el("th", { scope: "col", class: "ir-num" }, dataset.label)))),
        el("tbody", {}, ...labels.map((label, i) => el("tr", {},
            el("td", {}, label),
            ...datasets.map(dataset => el("td", { class: "ir-num" }, dataset.displayValues[i] ?? ""))))));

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
        type,
        preview,
        horizontal: view.orientation?.toLowerCase() === "horizontal",
        labels,
        datasets,
        stacked: view.stack?.toLowerCase() === "stacked",
        hole: !!view.hole,
        labelAxisTitle: view.labelAxisTitle ?? null,
        valueAxisTitle: view.valueAxisTitle ?? null,
        locale,
    });
}
