// Active-table schema and capability context. Shapes are ordinary composable locations in a
// table ancestry; every terminal editor reads and writes exact nodes owned by the active table.

import { translate } from "../core/localization.js";
import { fnLabel } from "./render/format.js";
import {
    columnFilterable,
    columnSortable,
} from "./schema.js";
import {
    activeChain,
    activeShapeLocation,
    activeTableSchema,
    editTerminalComposable,
    lookupValue,
    modeOf,
    sameColumn,
    setMapEntry,
    tableEntry,
    terminalComposableLocation,
} from "./state.js";

/**
 * Returns defensive copies of the supplied schema columns.
 *
 * @param {Array<object>|null|undefined} columns - Schema column descriptors to detach.
 * @returns {Array<object>} Shallow copies in source order, or an empty array.
 */
const copyColumns = columns => (columns ?? []).map(column => ({ ...column }));
/**
 * Returns the normalized kind of a composable operation.
 *
 * @param {object|null|undefined} composable - The composable whose kind token will be normalized.
 * @returns {string} The normalized composable kind.
 */
const kindOf = composable => String(composable?.kind ?? "").trim().toLowerCase();

/**
 * Replaces the source-name portion of a generated label while preserving its surrounding text.
 *
 * @param {string} label - The generated label to inspect.
 * @param {string} original - The original source label to replace.
 * @param {string} replacement - The display text that replaces the matched source label.
 * @returns {string} The label with its source portion replaced when present.
 */
const replaceLabel = (label, original, replacement) => {
    if (!original || !replacement) return label;
    const at = String(label ?? "").toLowerCase().indexOf(String(original).toLowerCase());
    return at < 0
        ? label
        : `${label.slice(0, at)}${replacement}${label.slice(at + String(original).length)}`;
};

// Protocol contract: neutral columns for one completed table, before the client layers label
// composables over them. Keeping this surface separate is important to editors: an effective
// heading is not the structural default against which an override should be cleared.
/**
 * Returns the schema columns produced by the requested table before label overrides.
 *
 * @param {object} w - The report controller containing document caches, the latest response, and base schema.
 * @param {string} [requested=w.doc?.activeTable] - The requested table identifier; when omitted, the active table is used.
 * @returns {Array<object>} The structural table columns.
 */
export function structuralTableColumns(w, requested = w.doc?.activeTable) {
    const entry = tableEntry(w.doc, requested);
    if (Array.isArray(entry?.table?.schema)) return copyColumns(entry.table.schema);
    if (entry && sameColumn(entry.id, w.doc?.activeTable)) {
        const response = w.lastResult?.availableColumns;
        if (Array.isArray(response)) return copyColumns(response);
    }
    if (String(entry?.table?.from ?? "").trim().toLowerCase() === "definition")
        return copyColumns(w.schema?.columns);
    return [];
}

/**
 * Returns the schema column whose name matches the supplied identifier.
 *
 * @param {Array<object>} columns - The schema columns to search.
 * @param {string} name - The logical column name to compare case-insensitively.
 * @returns {object|undefined} The matching schema column, or `undefined` when absent.
 */
const columnFrom = (columns, name) => (columns ?? [])
    .find(column => sameColumn(column.name, name));

const aggregateNames = new Map([
    ["sum", "sum"],
    ["avg", "avg"],
    ["median", "median"],
    ["min", "min"],
    ["max", "max"],
    ["count", "count"],
    ["countdistinct", "countDistinct"],
]);
/**
 * Normalizes an aggregate-function name to its canonical spelling.
 *
 * @param {unknown} value - The authored aggregate token.
 * @returns {string} Canonical `countDistinct` casing for recognized functions, otherwise trimmed source text.
 */
const aggregateName = value => {
    const raw = String(value ?? "").trim();
    return aggregateNames.get(raw.toLowerCase()) ?? raw;
};
/**
 * Builds the structural label the server gives an aggregate, which is the same in every language.
 *
 * @param {string} fn - The authored aggregate token.
 * @param {string} label - The source column label.
 * @returns {string} The server's aggregate label.
 */
const structuralAggregateLabel = (fn, label) => `${aggregateName(fn)}(${label})`;
/**
 * Builds the heading a reader sees for an aggregate, in the report's language.
 *
 * @param {object} w - The report controller providing localization.
 * @param {string} fn - The authored aggregate token.
 * @param {string} label - The source column's heading.
 * @returns {string} The aggregate heading.
 */
const aggregateHeading = (w, fn, label) => translate(w, "aggregate.heading",
    { token: aggregateName(fn), function: fnLabel(w, aggregateName(fn)), column: label });

/**
 * Collects the headings of a table chain. `labels` holds what authored label maps and generated
 * metrics resolve to. `generated` holds each generated column's own heading over unrenamed sources, which is what
 * remains when its label is cleared; the server's schema has it in English only.
 */
const headingsOf = w => ({
    w, labels: {}, generated: {},
    shown(column) { return lookupValue(this.labels, column.name) ?? this.neutral(column); },
    neutral(column) { return lookupValue(this.generated, column.name) ?? column.label; },
    add(name, heading, neutral) {
        setMapEntry(this.labels, name, heading);
        setMapEntry(this.generated, name, neutral);
    },
});

/**
 * Deletes every own entry from the supplied map object.
 *
 * @param {object} map - The mutable plain-object map to empty.
 * @returns {void} No value.
 *
 * Side effects: mutates the supplied map.
 */
const clearMap = map => {
    for (const key of Object.keys(map)) delete map[key];
};

/**
 * Optionally clears a label map, then merges its valid non-empty label entries.
 *
 * @param {object} target - The case-insensitive destination label map.
 * @param {object|null|undefined} values - Authored column-to-label entries; arrays are ignored.
 * @param {boolean} clear - Whether to delete existing entries before merging.
 * @returns {void} No value.
 *
 * Side effects: mutates the supplied label map.
 */
const mergeLabels = (target, values, clear) => {
    if (clear) clearMap(target);
    if (!values || typeof values !== "object" || Array.isArray(values)) return;
    for (const [name, label] of Object.entries(values)) {
        if (!String(name).trim() || typeof label !== "string" || !label.trim()) continue;
        setMapEntry(target, name, label.trim());
    }
};

/**
 * Returns a column name made unique against the supplied schema.
 *
 * @param {Array<object>} columns - Existing schema columns whose names are reserved.
 * @param {string} candidate - The proposed identifier or name to make unique.
 * @returns {string} The unique name.
 */
const uniqueName = (columns, candidate) => {
    const used = new Set((columns ?? []).map(column => String(column.name).toLowerCase()));
    while (used.has(candidate.toLowerCase())) candidate = `_${candidate}`;
    return candidate;
};

/**
 * Builds grouped-result columns and records labels for generated metrics.
 *
 * @param {object} shape - The group declaration containing dimensions and metric rules.
 * @param {Array<object>} input - The pre-group schema columns.
 * @param {object} headings - The chain's headings, which receive an entry for each generated metric and for the row count.
 * @returns {Array<object>} The grouped result-schema columns.
 *
 * Side effects: adds to the supplied headings.
 */
const applyGroupLabels = (shape, input, headings) => {
    const dimensions = (shape.by ?? []).map(name => columnFrom(input, name)).filter(Boolean);
    const metrics = [];
    for (const metric of shape.values ?? []) {
        const source = columnFrom(input, metric?.col);
        const id = String(metric?.id ?? "").trim();
        if (!source || !id) continue;
        headings.add(id, aggregateHeading(headings.w, metric.fn, headings.shown(source)),
            aggregateHeading(headings.w, metric.fn, headings.neutral(source)));
        metrics.push({
            name: id,
            label: structuralAggregateLabel(metric.fn, source.label),
            type: "number",
        });
    }
    const countName = uniqueName([...dimensions, ...metrics], "__count");
    const count = translate(headings.w, "aggregate.count");
    headings.add(countName, count, count);
    return [
        ...dimensions,
        { name: countName, label: "Count", type: "number" },
        ...metrics,
    ];
};

/**
 * Builds chart-result columns and records a label for every generated metric.
 *
 * @param {object} shape - The chart declaration containing optional label and series roles and the metric rules.
 * @param {Array<object>} input - The pre-chart schema columns.
 * @param {object} headings - The chain's headings, which receive an entry for each generated metric.
 * @returns {Array<object>} The chart result-schema columns in role order: label, series, metrics.
 *
 * Side effects: adds to the supplied headings.
 */
const applyChartLabels = (shape, input, headings) => {
    // A KPI view has no label column and a chart may add a series; neither changes how a metric is named.
    const dimensions = [shape.label, shape.series].map(name => columnFrom(input, name)).filter(Boolean);
    const metrics = [];
    for (const rule of shape.values ?? []) {
        const id = String(rule?.id ?? "").trim();
        const named = String(rule?.col ?? "").trim() !== "";
        const value = named ? columnFrom(input, rule.col) : undefined;
        // A metric over a column this schema does not know keeps the label the server gave it.
        if (!id || (named && !value)) continue;
        const heading = source => value && rule.fn ? aggregateHeading(headings.w, rule.fn, source) : source;
        const count = value ? null : translate(headings.w, "aggregate.count");
        headings.add(id, heading(count ?? headings.shown(value)), heading(count ?? headings.neutral(value)));
        metrics.push({
            name: id,
            label: value && rule.fn ? structuralAggregateLabel(rule.fn, value.label) : value?.label ?? "Count",
            type: "number",
        });
    }
    return [...dimensions, ...metrics];
};

/**
 * Rewrites the metric that ends a generated pivot label: in the report's language, over the source's heading.
 *
 * @param {object} w - The report controller providing localization.
 * @param {string} label - The structural generated pivot label.
 * @param {string} fn - The metric aggregate token.
 * @param {string} structuralSource - The schema-derived source name for the pivot metric.
 * @param {string} displaySource - The display label currently shown for the pivot metric's source.
 * @returns {string} The pivot label with its display source updated.
 */
const replacePivotMetricSource = (w, label, fn, structuralSource, displaySource) => {
    const structural = ` · ${structuralAggregateLabel(fn, structuralSource)}`;
    const source = String(label ?? "");
    return !source.toLowerCase().endsWith(structural.toLowerCase())
        ? source
        : `${source.slice(0, -structural.length)} · ${aggregateHeading(w, fn, displaySource)}`;
};

// The server writes an empty pivot key as this word, whatever the language.
const BLANK_PIVOT_KEY = "(blank)";
/** Translates the empty keys in a generated pivot label. */
const localizePivotKeys = (w, label) => String(label ?? "").split(" · ")
    .map(part => part === BLANK_PIVOT_KEY ? translate(w, "grid.blank") : part).join(" · ");

/**
 * Applies display labels to generated pivot metrics while preserving structural identities.
 *
 * @param {object} shape - The pivot declaration containing row dimensions and metric rules.
 * @param {Array<object>} input - The pre-pivot schema columns.
 * @param {Array<object>} output - The pivot output columns whose labels are being resolved.
 * @param {object} headings - The chain's headings, which receive an entry for each generated pivot cell.
 * @returns {Array<object>} The relabeled pivot result-schema columns.
 *
 * Side effects: adds to the supplied headings.
 */
const applyPivotLabels = (shape, input, output, headings) => {
    const metrics = (shape.values ?? []).flatMap(metric => {
        const source = columnFrom(input, metric?.col);
        return source ? [{ metric, source }] : [];
    });
    for (const column of output) {
        if (!column.pivotMetricId) continue;
        // One metric, or the plain count, leaves the keys alone to name the column.
        const match = metrics.length < 2 ? null : metrics.find(({ metric }) =>
            sameColumn(metric?.id, column.pivotMetricId));
        const keys = localizePivotKeys(headings.w, column.label);
        const label = source => match
            ? replacePivotMetricSource(headings.w, keys, match.metric.fn, match.source.label, source)
            : keys;
        headings.add(column.name,
            label(match && headings.shown(match.source)), label(match && headings.neutral(match.source)));
    }
    return output.length
        ? output
        : (shape.rows ?? []).map(name => columnFrom(input, name)).filter(Boolean);
};

/**
 * Adds missing computed columns to a defensive copy of the input schema.
 *
 * @param {object} composable - The compute declaration containing authored synthetic columns.
 * @param {Array<object>} input - The schema columns available before computation.
 * @returns {Array<object>} A copied schema containing any missing computed columns.
 */
const applyComputedSchema = (composable, input) => {
    const result = copyColumns(input);
    for (const rule of composable.computed ?? []) {
        const name = String(rule?.id ?? "").trim();
        if (!name || columnFrom(result, name)) continue;
        result.push({
            name,
            label: typeof rule.label === "string" && rule.label.trim() ? rule.label.trim() : name,
            type: "other",
            computed: true,
        });
    }
    return result;
};

// Protocol contract: fold labels in the server's natural semantic order for each selected
// table. Shape always precedes same-table Compute and Labels regardless of array position.
// Generated labels therefore see completed parent metadata, while a same-table label cannot
// leak backward and rewrite an already-built metric. Cached schemas close each named-table
// boundary. Within unfamiliar foreign compositions, the synthesized schema is deliberately
// best-effort.
/**
 * Folds inherited and owner-local label composables across the active table chain.
 *
 * @param {object} w - The report controller containing the active table chain, schema caches, and label composables.
 * @returns {object} The effective headings after semantic-order folding, with each generated column's own heading.
 */
function foldedHeadings(w) {
    const headings = headingsOf(w);
    const { labels } = headings;
    let columns = copyColumns(w.schema?.columns);
    for (const entry of activeChain(w.doc)) {
        const composables = entry.table?.composables ?? [];
        const completed = structuralTableColumns(w, entry.id);
        const shapes = composables.filter(composable =>
            ["group", "pivot", "chart"].includes(kindOf(composable)));

        for (let index = 0; index < shapes.length; index++) {
            const composable = shapes[index];
            const kind = kindOf(composable);
            switch (kind) {
                case "group":
                    columns = applyGroupLabels(composable, columns, headings);
                    break;
                case "chart":
                    columns = applyChartLabels(composable, columns, headings);
                    break;
                case "pivot":
                    columns = applyPivotLabels(
                        composable,
                        columns,
                        index + 1 < shapes.length ? [] : completed,
                        headings);
                    break;
            }
        }

        for (const composable of composables)
            if (kindOf(composable) === "compute")
                columns = applyComputedSchema(composable, columns);

        const labelMaps = composables.flatMap(composable =>
            kindOf(composable) === "labels"
                && composable.labels
                && typeof composable.labels === "object"
                && !Array.isArray(composable.labels)
                ? [composable.labels]
                : []);
        if (labelMaps.some(values => Object.keys(values).length === 0))
            clearMap(labels);
        for (const values of labelMaps) {
            if (Object.keys(values).length === 0) continue;
            mergeLabels(labels, values, false);
        }
        if (completed.length) columns = completed;
    }
    return headings;
}

/**
 * Returns the heading a column has when the report gives it no label of its own.
 *
 * @param {object} w - The report controller containing the active table chain.
 * @param {string} name - The terminal column identifier.
 * @returns {string|undefined} The generated or structural heading, or undefined for an unknown column.
 */
export function defaultColumnHeading(w, name) {
    const column = columnFrom(structuralTableColumns(w), name);
    return column && foldedHeadings(w).neutral(column);
}

// Cache policy: complete active-table schema, independent of the current projection. The
// server returns it in the selected table's cache; the last result's columns cover a cache the
// client invalidated for an in-flight edit, and the definition columns cover the first request.
/**
 * Returns the effective columns produced at the active table's terminal boundary.
 *
 * @param {object} w - The report controller containing active-table caches and effective labels.
 * @returns {Array<object>} The terminal table columns.
 */
export function terminalTableColumns(w) {
    const columns = structuralTableColumns(w);
    if (columns.length) {
        const headings = foldedHeadings(w);
        return columns.map(column => {
            const label = headings.shown(column);
            return label ? { ...column, label } : column;
        });
    }
    return copyColumns(activeTableSchema(w.doc)
        ?? w.lastResult?.availableColumns
        ?? w.schema?.columns);
}

/**
 * A packaged shape editor can replace its exact node independent of storage position. Natural ordering
 * guarantees that its input is the completed parent table, so siblings written before it in JSON do
 * not obscure that schema.
 *
 * @param {object|null|undefined} location - The resolved shape location.
 * @returns {boolean} Whether an existing shape node is available for exact replacement.
 */
export const shapeEditable = location => !!location;

// Cache policy: schema before a UI-authored shape, or the base schema selected for a new view.
// A shape is naturally first in its table, so its `from` table's cache is exact even when the
// shape is stored elsewhere in the composables array.
/**
 * Returns the effective input columns available to a report shape.
 *
 * @param {object} w - The report controller containing named-table schema caches and base schema.
 * @param {object|null} [location=null] - The existing shape's owning table location.
 * @param {string|null} [baseTableId=null] - The selected base table for a new shape.
 * @returns {Array<object>} The shape input columns.
 */
export function shapeInputColumns(w, location = null, baseTableId = null) {
    const owner = tableEntry(w.doc, location?.tableId);
    const inputId = owner?.table?.from ?? baseTableId;
    const input = tableEntry(w.doc, inputId);
    if (Array.isArray(input?.table?.schema)) return copyColumns(input.table.schema);
    if (String(inputId ?? "").trim().toLowerCase() === "definition")
        return copyColumns(w.schema?.columns);
    if (input && String(input.table?.from ?? "").trim().toLowerCase() === "definition")
        return copyColumns(input.table.schema ?? w.schema?.columns);
    return [];
}

/**
 * Returns the dimension-column identifiers used by the supplied shape.
 *
 * @param {object} doc - The report state whose active owned shape will be inspected.
 * @returns {Array<string>} The shape dimensions.
 */
const shapeDimensions = doc => {
    const shape = activeShapeLocation(doc)?.composable;
    if (kindOf(shape) === "group") return [...(shape.by ?? [])];
    return kindOf(shape) === "pivot" ? [...(shape.rows ?? [])] : [];
};

/**
 * Builds the active table context used by report editors and renderers.
 *
 * @param {object} w - The report controller whose active table, columns, features, and editing helpers are exposed.
 * @returns {object} The active table context and its editing helpers.
 */
export function tableContext(w) {
    const columns = terminalTableColumns(w);
    const tableId = w.doc?.activeTable;
    return {
        mode: modeOf(w.doc),
        tableId,
        columns,
        dims: shapeDimensions(w.doc),
        /**
         * Resolves one terminal composable owned by this context's active table.
         * @param {object} doc - The report state to inspect.
         * @param {string} kind - The terminal composable kind.
         * @returns {object|null} The composable, or `null` when absent.
         */
        node(doc, kind) {
            return terminalComposableLocation(doc, kind, tableId)?.composable ?? null;
        },
        /**
         * Creates or edits one terminal composable owned by this context's active table.
         * @param {object} doc - The mutable report state clone.
         * @param {string} kind - The terminal composable kind.
         * @param {Function} mutate - The callback that updates the resolved composable.
         * @returns {object} The edited composable location returned by `editTerminalComposable`.
         * Side effects: mutates `doc`.
         */
        edit(doc, kind, mutate) {
            return editTerminalComposable(doc, kind, mutate, tableId);
        },
        // Protocol contract: the server dependency-orders computed columns. Existing local
        // outputs are therefore valid inputs to a new rule; an editor removes only its own id.
        computeTokens: columns,
        sortColumns: columns.filter(column => columnSortable(w, column.name)),
        filterColumns: columns.filter(column => columnFilterable(w, column.name)),
    };
}

/**
 * The active table's currently visible, still-valid column names. An explicit select can outlive a
 * removed column or use different casing, so callers get canonical surviving names before editing it.
 *
 * @param {object} ctx - The active table context containing canonical terminal columns and a select-node resolver.
 * @param {object} w - The report controller whose state contains the explicit selection.
 * @returns {Array<string>} The visible table column names.
 */
export function visibleTableColumnNames(ctx, w) {
    const explicit = ctx.node(w.doc, "select")?.columns;
    if (Array.isArray(explicit)) {
        return explicit
            .map(name => ctx.columns.find(column => sameColumn(column.name, name))?.name)
            .filter(name => name !== undefined);
    }
    return ctx.columns.map(column => column.name);
}
