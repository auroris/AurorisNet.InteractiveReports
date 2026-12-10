import { assignShapeMetricIds, createView, pruneRetiredChartOutputs, replaceComposable, sameColumn } from "../state.js";

/** Restores the editable fields using the source schema's spelling for native option values. */
export function draftFrom(mode, shape, columns) {
    const column = name => columns.find(c => sameColumn(c.name, name))?.name ?? name ?? "";
    const values = (shape?.values ?? [{ fn: "count" }]).map(metric => {
        const fn = metric.fn?.toLowerCase();
        return { id: metric.id, col: column(metric.col), fn: fn === "countdistinct" ? "countDistinct" : fn ?? "" };
    });
    let type = mode === "calendar" ? mode : shape?.type?.toLowerCase() ?? "bar";
    if (type === "bar" && shape?.orientation?.toLowerCase() !== "horizontal") type = "column";
    if (type === "pie" && shape.hole) type = "donut";
    return {
        type,
        label: column(shape?.label), values, series: column(shape?.series), stack: shape?.stack?.toLowerCase() ?? "none",
        bucket: shape?.bucket ?? "", weekStart: shape?.weekStart ?? "",
        sortBy: shape?.sort?.by?.toLowerCase() ?? "label", dir: shape?.sort?.dir?.toLowerCase() ?? "asc",
        labelAxisTitle: shape?.labelAxisTitle ?? "", valueAxisTitle: shape?.valueAxisTitle ?? "",
        start: column(shape?.start), end: column(shape?.end), title: column(shape?.title),
        category: column(shape?.category), layout: shape?.layout ?? "month",
    };
}

/** A type switch changes visibility. Each field retains its value for the next compatible type. */
export const switchType = (draft, type) => ({ ...draft, type });

/** Pie and Donut use the first value while the draft keeps the other metric rows for cartesian charts. */
export const isPie = type => type === "pie" || type === "donut";

/** Scatter and bubble define positional numeric roles and optional grouping. */
export const isPointChart = type => type === "scatter" || type === "bubble";

/** Selects the applicable metric rows while preserving hidden rows during gallery changes. */
export function editableMetrics(draft, columns) {
    if (isPointChart(draft.type)) {
        return Array.from({ length: draft.type === "bubble" ? 3 : 2 }, (_, i) => {
            const metric = draft.values[i] ?? { key: "point-" + i, col: "", fn: "count" };
            if (!draft.label && !columns.some(col => col.type === "number" && sameColumn(col.name, metric.col)))
                return { ...metric, col: "" };
            return metric;
        });
    }
    const single = isPie(draft.type) || (draft.type !== "kpi" && draft.series && !sameColumn(draft.series, draft.label));
    return single ? draft.values.slice(0, 1) : draft.values;
}

/** Determines when the required roles form a visualization that can be submitted. */
export function ready(draft, columns) {
    if (draft.type === "calendar") return Boolean(draft.start && draft.title);
    if (isPointChart(draft.type) && !draft.label) return editableMetrics(draft, columns).every(metric => metric.col);
    return (draft.type === "kpi" || isPointChart(draft.type) || !!draft.label)
        && editableMetrics(draft, columns).every(metric => metric.col || metric.fn === "count");
}

/** Builds a composable from the fields applicable to the currently selected gallery entry. */
export function shapeFrom(doc, draft, previous, columns) {
    if (draft.type === "calendar") {
        const shape = { kind: "calendar", start: draft.start, title: draft.title, layout: draft.layout };
        for (const key of ["end", "category", "weekStart"]) if (draft[key]) shape[key] = draft[key];
        return shape;
    }
    const pie = isPie(draft.type);
    const type = pie ? "pie" : draft.type === "column" ? "bar" : draft.type;
    const point = isPointChart(type);
    const series = !pie && type !== "kpi" && !sameColumn(draft.series, draft.label) && draft.series;
    const metrics = editableMetrics(draft, columns);
    const aggregated = point ? !!draft.label : type === "kpi" || series || metrics.length > 1;
    const rows = metrics.map(metric => ({
        id: metric.id, col: metric.col || undefined, fn: point && !draft.label ? undefined : metric.fn || (aggregated ? "count" : undefined),
    }));
    // Reserve each unchanged row's own id first, including indistinguishable duplicate metrics.
    const retained = rows.map(row => previous?.values?.find(old => old.id === row.id
        && (sameColumn(old.col, row.col) || old.col == null && row.col == null)
        && old.fn?.toLowerCase() === row.fn?.toLowerCase()));
    const replacements = assignShapeMetricIds(doc, rows.filter((_, i) => !retained[i]),
        previous?.values?.filter(old => !retained.includes(old)), columns).values;
    let next = 0;
    const values = rows.map((row, i) => retained[i] ? { ...row, id: retained[i].id } : replacements[next++]);
    const shape = { kind: "chart", type, values };
    if (type === "kpi") return shape;
    if (draft.label) shape.label = draft.label;
    if (!point) shape.sort = { by: aggregated ? "label" : draft.sortBy, dir: draft.dir };
    if (type === "bar") shape.orientation = draft.type === "bar" ? "horizontal" : "vertical";
    if (!pie) {
        if (series) shape.series = series;
        if (draft.labelAxisTitle.trim()) shape.labelAxisTitle = draft.labelAxisTitle.trim();
        if (draft.valueAxisTitle.trim()) shape.valueAxisTitle = draft.valueAxisTitle.trim();
    }
    if (draft.type === "donut") shape.hole = true;
    if (["bar", "area"].includes(type) && draft.stack === "stacked") shape.stack = "stacked";
    if (!point && draft.bucket && columns.some(c => sameColumn(c.name, draft.label) && c.type === "date")) {
        shape.bucket = draft.bucket;
        if (draft.bucket === "week" && draft.weekStart) shape.weekStart = draft.weekStart;
    }
    return shape;
}

/** Applies the same exact replacement or allocation to an isolated preview copy or the Apply transaction. */
export function writeView(doc, draft, target, columns) {
    const previous = target.location?.composable;
    const shape = shapeFrom(doc, draft, previous, columns);
    const location = target.location ? replaceComposable(doc, target.location, shape)
        : createView(doc, shape.kind, shape, target.baseTableId);
    doc.activeTable = location.tableId;
    if (previous && (previous.kind.trim().toLowerCase() === "chart" || shape.kind === "chart")) {
        if (shape.kind === "calendar") {
            location.table.composables = location.table.composables.filter(node =>
                !["select", "sort", "break", "aggregate", "highlight"].includes(node.kind.trim().toLowerCase()));
            location.composableIndex = location.table.composables.indexOf(location.composable);
        }
        pruneRetiredChartOutputs(doc, location.tableId, previous, shape, columns);
    }
    return location;
}

/** Matches errors to the exact edited table and composable; a metric-level failure applies to its column and function. */
export function fieldMessages(validation, path, field) {
    if (!validation) return [];
    const messages = validation[path + "." + field] ?? [];
    const metric = /^(values\[\d+\])\.(?:col|fn)$/.exec(field);
    return metric ? [...messages, ...(validation[path + "." + metric[1]] ?? []), ...(validation[path + ".values"] ?? [])] : messages;
}
