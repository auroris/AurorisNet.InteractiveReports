import { assignShapeMetricIds, createView, pruneRetiredChartOutputs, pruneRetiredMetrics, replaceComposable, sameColumn } from "../state.js";

/** Restores the editable fields using the source schema's spelling for native option values. */
export function draftFrom(mode, shape, columns) {
    const column = name => columns.find(c => sameColumn(c.name, name))?.name ?? name ?? "";
    const metric = shape?.values?.[0];
    const token = metric?.fn?.toLowerCase();
    return {
        type: mode === "calendar" ? "calendar" : shape?.type?.toLowerCase() === "bar" || !shape
            ? (shape?.orientation?.toLowerCase() === "horizontal" ? "bar" : "column") : shape.type.toLowerCase(),
        label: column(shape?.label), col: column(metric?.col), fn: metric ? (token === "countdistinct" ? "countDistinct" : token ?? "") : "count",
        bucket: shape?.bucket ?? "", weekStart: shape?.weekStart ?? "",
        sortBy: shape?.sort?.by?.toLowerCase() ?? "label", dir: shape?.sort?.dir?.toLowerCase() ?? "asc",
        labelAxisTitle: shape?.labelAxisTitle ?? "", valueAxisTitle: shape?.valueAxisTitle ?? "",
        start: column(shape?.start), end: column(shape?.end), title: column(shape?.title),
        category: column(shape?.category), layout: shape?.layout ?? "month",
    };
}

/** A type switch changes visibility. Each field retains its value for the next compatible type. */
export const switchType = (draft, type) => ({ ...draft, type });

/** Determines when the required roles form a visualization that can be submitted. */
export const ready = draft => draft.type === "calendar" ? Boolean(draft.start && draft.title)
    : Boolean(draft.label && (draft.col || draft.fn?.toLowerCase() === "count"));

/** Builds a composable from the fields applicable to the currently selected gallery entry. */
export function shapeFrom(doc, draft, previous, columns) {
    if (draft.type === "calendar") {
        const shape = { kind: "calendar", start: draft.start, title: draft.title, layout: draft.layout };
        for (const key of ["end", "category", "weekStart"]) if (draft[key]) shape[key] = draft[key];
        return shape;
    }
    const type = draft.type === "column" ? "bar" : draft.type;
    const first = { col: draft.col || undefined, fn: draft.fn || undefined };
    const { values } = assignShapeMetricIds(doc, [first], previous?.values?.slice(0, 1), columns);
    if (type !== "pie" && previous?.values?.length > 1)
        values.push(...structuredClone(previous.values.slice(1)));
    const shape = { kind: "chart", type, label: draft.label, values,
        sort: { by: draft.sortBy, dir: draft.dir } };
    if (type === "bar") shape.orientation = draft.type === "bar" ? "horizontal" : "vertical";
    if (type !== "pie") {
        if (previous?.series != null) shape.series = previous.series;
        if (draft.labelAxisTitle.trim()) shape.labelAxisTitle = draft.labelAxisTitle.trim();
        if (draft.valueAxisTitle.trim()) shape.valueAxisTitle = draft.valueAxisTitle.trim();
    } else if (previous?.hole != null) shape.hole = previous.hole;
    if (["bar", "area"].includes(type) && previous?.stack != null) shape.stack = previous.stack;
    if (draft.bucket && columns.some(c => sameColumn(c.name, draft.label) && c.type === "date")) {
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
    if (previous?.kind.trim().toLowerCase() === "chart") {
        if (shape.kind === "calendar") pruneRetiredMetrics(doc, location.tableId, previous.values.map(metric => metric.id));
        else pruneRetiredChartOutputs(doc, location.tableId, previous, shape);
    }
}

/** Matches errors to the exact edited table and composable; a metric-level failure applies to its column and function. */
export function fieldMessages(validation, path, field) {
    if (!validation) return [];
    const key = field === "col" || field === "fn" ? "values[0]." + field : field;
    const messages = validation[path + "." + key] ?? [];
    if (key.startsWith("values[0].")) return [...messages, ...(validation[path + ".values[0]"] ?? []), ...(validation[path + ".values"] ?? [])];
    return messages;
}
