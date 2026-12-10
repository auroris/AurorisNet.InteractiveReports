// Composable table compiler and SQL query generator for SQLite WASM.
// Compiles the named-table relation graph, composables (compute, filter, group, pivot, chart, etc.),
// toolbar search, sorts, and terminal queries (page rows, count, aggregates, break totals, highlights).

import { ExprError, parseExpression } from "./expressions/parser.js";
import { dateBucketSql, emitSqlite, escapeLikePattern, expressionType } from "./expressions/emitter.js";
import { CHART_AGGREGATE_FUNCTIONS, prettify } from "./schema.js";

/**
 * Deep copies and resolves a submitted report state against the definition's default state.
 *
 * @param {object|null} defaults
 * @param {object} requested
 * @param {number} [defaultPageSize=50]
 * @returns {object} Detached effective report state
 */
export function resolveReportState(defaults, requested, defaultPageSize = 50) {
    const copy = obj => obj ? JSON.parse(JSON.stringify(obj)) : null;

    const base = copy(defaults) || {};
    const req = copy(requested) || {};

    const state = {
        search: req.search !== undefined ? req.search : (base.search || null),
        page: req.page ? copy(req.page) : (base.page ? copy(base.page) : { index: 1, size: defaultPageSize }),
        activeTable: req.activeTable || base.activeTable || "base",
        tables: req.tables && Object.keys(req.tables).length > 0
            ? copy(req.tables)
            : (base.tables && Object.keys(base.tables).length > 0
                ? copy(base.tables)
                : {
                    base: {
                        from: "definition",
                        schema: null,
                        composables: [],
                    },
                }),
    };

    if (!state.tables[state.activeTable]) {
        state.activeTable = Object.keys(state.tables)[0] || "base";
        if (!state.tables[state.activeTable]) {
            state.tables[state.activeTable] = {
                from: "definition",
                schema: null,
                composables: [],
            };
        }
    }

    validateChartDeclarations(state.tables);
    for (const [id, table] of Object.entries(state.tables)) {
        for (const [index, comp] of (table?.composables ?? []).entries()) {
            const kind = String(comp.kind).trim().toLowerCase();
            const path = `tables.${id}.composables[${index}]`;
            for (const field of ["series", "stack", "hole"])
                if (comp[field] != null && kind !== "chart") throw new DocumentValidationError(`${path}.${field}`, `${field} requires a chart`);
            if (comp.bucket != null && kind !== "chart")
                throw new DocumentValidationError(`${path}.bucket`, "bucket requires a chart");
            if (comp.weekStart != null && !["chart", "calendar"].includes(kind))
                throw new DocumentValidationError(`${path}.weekStart`, "weekStart requires a week bucket");
            if (kind === "group" || kind === "pivot") {
                for (const [i, metric] of (comp.values || []).entries()) {
                    if (metric?.col == null) throw new DocumentValidationError(`${path}.values[${i}].col`, "a value is required (null is not accepted)");
                    if (metric.fn == null) throw new DocumentValidationError(`${path}.values[${i}].fn`, "function is required");
                }
            }
        }
    }
    if (req.range != null) state.range = req.range;
    if ((requested?.parameters ?? defaults?.parameters) != null) state.parameters = requested?.parameters ?? defaults.parameters;
    if (requested?.asOf != null) state.asOf = requested.asOf;
    return state;
}

/** A path-specific report diagnostic safe to display alongside localized validation text. */
export class DocumentValidationError extends Error {
    constructor(path, message) {
        super(`${path}: ${message}`);
        this.validation = { [path]: [message] };
    }
}

/** Checks the chart metric contract and document-wide identities for queries and persisted documents. */
export function validateChartDeclarations(tables) {
    const chartIds = new Set();
    const declarations = [];
    for (const [id, table] of Object.entries(tables ?? {})) {
        for (const [index, comp] of (table?.composables ?? []).entries()) {
            const kind = String(comp?.kind).trim().toLowerCase();
            const field = kind === "compute" ? "computed" : ["group", "pivot", "chart"].includes(kind) ? "values" : null;
            if (field && Array.isArray(comp[field])) {
                for (const [ruleIndex, rule] of comp[field].entries()) {
                    if (typeof rule?.id === "string")
                        declarations.push({ id: rule.id, table: id, kind: comp.kind.trim(), index, ruleIndex,
                            path: `tables.${id}.composables[${index}].${field}[${ruleIndex}].id` });
                }
            }
            if (kind === "chart") {
                const path = `tables.${id}.composables[${index}]`;
                for (const field of Object.keys(comp)) {
                    if (!["kind", "type", "label", "values", "series", "stack", "hole", "bucket", "weekStart", "orientation", "sort", "labelAxisTitle", "valueAxisTitle"].includes(field))
                        throw new DocumentValidationError(`${path}.${field}`, `unknown chart field '${field}'`);
                }
                const type = typeof comp.type === "string" ? comp.type.toLowerCase() : "";
                if (!["bar", "line", "area", "pie", "scatter", "bubble", "kpi"].includes(type))
                    throw new DocumentValidationError(`${path}.type`, `chart type must be 'bar', 'line', 'area', 'pie', 'scatter', 'bubble', or 'kpi', got '${comp.type ?? ""}'`);
                const pointChart = type === "scatter" || type === "bubble";
                if (pointChart || type === "kpi") {
                    for (const field of ["bucket", "weekStart", "sort"])
                        if (comp[field] != null) throw new DocumentValidationError(`${path}.${field}`, `${field} is not allowed on a ${type} chart`);
                }
                if (type === "kpi" && comp.label != null) throw new DocumentValidationError(`${path}.label`, "a kpi chart cannot have a label");
                if (comp.label != null && typeof comp.label !== "string") throw new DocumentValidationError(`${path}.label`, "label must be a column name");
                const count = Array.isArray(comp.values) ? comp.values.length : 0;
                if (type === "pie" && count !== 1)
                    throw new DocumentValidationError(`${path}.values`, "a pie chart requires exactly one metric");
                if (type === "scatter" && count !== 2) throw new DocumentValidationError(`${path}.values`, "a scatter chart requires exactly two metrics");
                if (type === "bubble" && count !== 3) throw new DocumentValidationError(`${path}.values`, "a bubble chart requires exactly three metrics");
                if (count < 1 || count > 8)
                    throw new DocumentValidationError(`${path}.values`, "a chart requires from 1 to 8 metrics");
                if (comp.series != null && typeof comp.series !== "string")
                    throw new DocumentValidationError(`${path}.series`, "series must be a column name");
                if (comp.series != null && (type === "pie" || type === "kpi"))
                    throw new DocumentValidationError(`${path}.series`, `a ${type} chart cannot have a series`);
                if (comp.series != null && !pointChart && count !== 1)
                    throw new DocumentValidationError(`${path}.series`, "a series requires exactly one metric");
                if (comp.stack != null && !["bar", "area"].includes(type))
                    throw new DocumentValidationError(`${path}.stack`, "stack requires a bar or area chart");
                if (comp.stack != null && !["none", "stacked"].includes(comp.stack))
                    throw new DocumentValidationError(`${path}.stack`, "stack must be none or stacked");
                if (comp.orientation != null && type !== "bar")
                    throw new DocumentValidationError(`${path}.orientation`, "orientation requires a bar chart");
                for (const field of ["labelAxisTitle", "valueAxisTitle"]) {
                    if ((type === "pie" || type === "kpi") && comp[field] != null)
                        throw new DocumentValidationError(`${path}.${field}`, `a ${type} chart cannot have an axis title`);
                    if (comp[field] != null && typeof comp[field] !== "string")
                        throw new DocumentValidationError(`${path}.${field}`, "axis titles must be text");
                }
                if (comp.orientation != null && !["", "vertical", "horizontal"].includes(String(comp.orientation).toLowerCase()))
                    throw new DocumentValidationError(`${path}.orientation`, `chart orientation must be 'vertical' or 'horizontal', got '${comp.orientation}'`);
                if (comp.hole != null && type !== "pie")
                    throw new DocumentValidationError(`${path}.hole`, "hole requires a pie chart");
                if (comp.hole != null && typeof comp.hole !== "boolean")
                    throw new DocumentValidationError(`${path}.hole`, "hole must be true or false");
                if (String(comp.sort?.by).toLowerCase() === "value" && (count !== 1 || comp.series != null))
                    throw new DocumentValidationError(`${path}.sort.by`, "sorting by value requires one metric and no series");
                for (const [i, metric] of comp.values.entries()) {
                    const metricPath = `${path}.values[${i}]`;
                    if (typeof metric?.id !== "string" || !/^ir[1-9]\d{0,17}$/.test(metric.id))
                        throw new DocumentValidationError(`${metricPath}.id`, `synthetic column id '${metric?.id ?? ""}' must use the canonical irN namespace, such as ir1`);
                    chartIds.add(metric.id);
                    if (metric.col != null && typeof metric.col !== "string")
                        throw new DocumentValidationError(`${metricPath}.col`, "a chart metric column must be a string");
                    if (metric.fn != null && (typeof metric.fn !== "string" || !CHART_AGGREGATE_FUNCTIONS.number.some(f => f.toLowerCase() === metric.fn.toLowerCase())))
                        throw new DocumentValidationError(`${metricPath}.fn`, "unknown chart aggregate function");
                    if (metric.col == null && metric.fn?.toLowerCase() !== "count")
                        throw new DocumentValidationError(`${metricPath}.col`, "a chart metric requires a column unless its function is count");
                    if (pointChart && comp.label == null && metric.fn != null)
                        throw new DocumentValidationError(`${metricPath}.fn`, `a ${type} chart without a label requires each-row metrics`);
                    if ((type === "kpi" || (pointChart && comp.label != null)) && metric.fn == null)
                        throw new DocumentValidationError(`${metricPath}.fn`, `this ${type} chart requires an aggregate function for each metric`);
                    if (!pointChart && metric.fn == null && (count !== 1 || comp.series != null))
                        throw new DocumentValidationError(`${metricPath}.fn`, "each metric requires an aggregate function with multiple metrics or a series");
                }
            }
        }
    }
    // The core compiler orders declarations by table, phase, kind, id, then source position.
    // This keeps both reported paths stable when an object has a different insertion order.
    const ordinal = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const compareName = (a, b) => ordinal(a.toUpperCase(), b.toUpperCase()) || ordinal(a, b);
    const phase = declaration => declaration.kind.toLowerCase() === "compute" ? 1 : 0;
    const first = new Map();
    for (const declaration of declarations.filter(d => chartIds.has(d.id)).sort((a, b) =>
        compareName(a.table, b.table) || phase(a) - phase(b) || compareName(a.kind, b.kind)
        || compareName(a.id, b.id) || a.index - b.index || a.ruleIndex - b.ruleIndex)) {
        if (first.has(declaration.id))
            throw new DocumentValidationError(declaration.path, `synthetic column id '${declaration.id}' is already declared at ${first.get(declaration.id)}; computed columns and shape metrics share one document-wide namespace`);
        first.set(declaration.id, declaration.path);
    }
}

/** Resolves the active table's ancestry and rejects cycles. */
function activeAncestry(document) {
    const ancestry = [];
    const visited = new Set();
    let tableId = document.activeTable;
    while (tableId && tableId.toLowerCase() !== "definition") {
        const table = document.tables[tableId];
        if (!table) throw new Error(`Unknown table '${tableId}' in report document.`);
        if (visited.has(tableId)) {
            const parent = ancestry.at(-1);
            throw new DocumentValidationError(`tables.${parent}.from`, `table delegation contains a cycle at '${tableId}'`);
        }
        visited.add(tableId);
        ancestry.push(tableId);
        tableId = table.from;
    }

    return ancestry;
}

/** Finds chart bindings required for the active table and for tables whose schema must be refreshed. */
export function savedChartTargets(document) {
    const charts = new Set(Object.keys(document.tables).filter(id =>
        document.tables[id].composables?.some(c => String(c?.kind).trim().toLowerCase() === "chart")));
    const targets = new Set();
    if (!charts.size) return targets;
    for (const [id, table] of Object.entries(document.tables)) {
        if (id !== document.activeTable && table.schema != null) continue;
        const chart = activeAncestry({ ...document, activeTable: id }).find(parent => charts.has(parent));
        if (chart) targets.add(id === document.activeTable ? id : chart);
    }
    return targets;
}

/** Binds a document's sort direction to its two supported values. */
function sortDirection(value, path) {
    const dir = String(value ?? "asc").toLowerCase();
    if (dir === "asc" || dir === "desc") return dir;
    throw new DocumentValidationError(path, "sort direction must be asc or desc");
}

/**
 * Counts authored computations on the active path, including disabled rules, before parsing expressions.
 * @param {object} document The report being compiled.
 */
function validateComputeBudget(document) {
    const ancestry = activeAncestry(document);
    let total = 0;
    const message = "at most 20 computed columns per report state";
    for (const id of ancestry.reverse()) {
        const paths = [];
        for (const [i, comp] of (document.tables[id].composables || []).entries()) {
            if (String(comp.kind).trim().toLowerCase() !== "compute") continue;
            const path = `tables.${id}.composables[${i}].computed`;
            const count = comp.computed?.length || 0;
            if (count > 20) throw new DocumentValidationError(path, message);
            total += count;
            paths.push(path);
        }
        if (total > 20) throw new DocumentValidationError(paths.sort()[0], message);
    }
}

/**
 * Orders a table's shape, computed dependencies and filters before terminal projection.
 * @param {Array<object>} composables Authored operations in document order.
 * @param {string[]} kinds Canonical kind for each composable.
 * @param {string} tableId Owning table id for computed-column diagnostics.
 * @param {Map<object, object>} expressions Receives each rule’s parsed expression and original document path.
 * @returns {Array<object>} Operations in canonical order.
 */
function orderedOperations(composables, kinds, tableId, expressions) {
    const pending = new Map();
    for (const [i, comp] of composables.entries()) {
        if (kinds[i] !== "compute") continue;
        for (const [j, rule] of (comp.computed || []).entries()) {
            if (rule.enabled === false) continue;
            const id = rule.id.toUpperCase();
            const path = `tables.${tableId}.composables[${i}].computed[${j}]`;
            if (pending.has(id))
                throw new DocumentValidationError(`${path}.id`, `duplicate computed column id '${rule.id}'`);
            const references = new Set();
            try {
                const ast = parseExpression(rule.expr);
                collectReferences(ast, references);
                expressions.set(rule, { ast, path, references });
            } catch (error) {
                if (error instanceof ExprError) throw new DocumentValidationError(`${path}.expr`, error.message);
                throw error;
            }
            pending.set(id, { rule, path, references });
        }
    }
    const ordered = [];
    const names = [...pending.keys()].sort();
    while (pending.size) {
        const next = names.find(id => pending.has(id)
            && ![...pending.get(id).references].some(reference => pending.has(reference.toUpperCase())));
        if (next === undefined) {
            const unresolved = names.filter(id => pending.has(id)).map(id => pending.get(id));
            const ids = unresolved.map(entry => `'${entry.rule.id}'`).join(", ");
            throw new DocumentValidationError(`${unresolved[0].path}.expr`, `computed column dependency cycle involves ${ids}`);
        }
        ordered.push(pending.get(next).rule);
        pending.delete(next);
    }
    const shapes = ["group", "pivot", "chart"];
    return [
        ...composables.filter((_, i) => shapes.includes(kinds[i])),
        { kind: "compute", computed: ordered },
        ...composables.filter((_, i) => kinds[i] === "filter"),
        ...composables.filter((_, i) => !shapes.includes(kinds[i]) && !["compute", "filter", "calendar"].includes(kinds[i])),
    ];
}

/** Collects column references from a parsed expression, including CASE branches and function arguments. */
function collectReferences(node, references) {
    if (node.type === "col") references.add(node.name);
    for (const value of Object.values(node)) {
        if (value !== null && typeof value === "object") collectReferences(value, references);
    }
}

/**
 * Helper to build an aggregate SQL expression for SQLite.
 *
 * @param {string} fn
 * @param {string} colSql
 * @returns {string}
 */
export function buildAggregateSql(fn, colSql) {
    const f = String(fn || "").toLowerCase();
    switch (f) {
        case "count":
            return `COUNT(${colSql})`;
        case "countdistinct":
            return `COUNT(DISTINCT ${colSql})`;
        case "sum":
            return `SUM(${colSql})`;
        case "avg":
            return `AVG(CAST(${colSql} AS REAL))`;
        case "min":
            return `MIN(${colSql})`;
        case "max":
            return `MAX(${colSql})`;
        case "median":
            // Fallback for scalar aggregate context (in GroupBy we use ranked window calculation)
            return `AVG(CAST(${colSql} AS REAL))`;
        default:
            return `SUM(${colSql})`;
    }
}

export class ComposableCompiler {
    /**
     * @param {import("./db.js").SqliteDatabase} db
     * @param {object} definition
     * @param {object} discoveredSchema
     */
    constructor(db, definition, discoveredSchema, base) {
        this.db = db;
        this.definition = definition;
        this.discoveredSchema = discoveredSchema;
        this.base = base;
        this.colCounter = 0;
        this.relCounter = 0;
    }

    nextCol(prefix = "__irc") {
        return `${prefix}${this.colCounter++}`;
    }

    nextRel(prefix = "ir_rel_") {
        return `${prefix}${this.relCounter++}`;
    }

    /**
     * Compiles a named table from the document, resolving ancestors recursively.
     *
     * @param {string} tableId
     * @param {object} document
     * @param {boolean} ordered Whether a descendant requires canonical phase and dependency ordering.
     * @returns {Promise<object>} Compiled table relation metadata
     */
    async compileTable(tableId, document, ordered = false) {
        const table = document.tables[tableId];
        if (!table) {
            throw new Error(`Unknown table '${tableId}' in report document.`);
        }

        const composables = table.composables || [];
        const kinds = composables.map(c => String(c.kind).trim().toLowerCase());
        const calendarIndex = kinds.indexOf("calendar");
        if (!ordered && ((tableId === document.activeTable && calendarIndex >= 0)
            || kinds.includes("chart"))) {
            validateComputeBudget(document);
            ordered = true;
        }
        const from = table.from || "definition";
        let relation;

        if (from.toLowerCase() === "definition") {
            // Initial base query relation
            const physical = {};
            const cols = [];
            for (const col of this.discoveredSchema.columns) {
                const alias = this.nextCol();
                physical[col.name.toUpperCase()] = alias;
                cols.push(`"${col.name.replace(/"/g, '""')}" AS "${alias}"`);
            }
            const querySql = `SELECT ${cols.join(", ")} FROM (${this.base.querySql}) AS ir_base`;
            relation = {
                querySql,
                bindings: [...this.base.bindings],
                schema: this.discoveredSchema.columns.map(c => ({ ...c })),
                physicalColumns: physical,
                formats: {},
                labels: {},
                visibleColumns: null,
                sorts: [],
                breaks: [],
                aggregates: [],
                highlights: [],
            };
        } else {
            // Compile ancestor table
            const parent = await this.compileTable(from, document, ordered);
            ordered ||= parent.ordered;
            relation = {
                querySql: parent.querySql,
                bindings: [...parent.bindings],
                schema: parent.schema.map(c => ({ ...c })),
                physicalColumns: { ...parent.physicalColumns },
                formats: { ...parent.formats },
                labels: { ...parent.labels },
                hasShape: parent.hasShape,
                chart: parent.chart,
                chartSorts: parent.chartSorts,
                visibleColumns: parent.visibleColumns ? [...parent.visibleColumns] : null,
                sorts: [],
                breaks: [],
                aggregates: [],
                highlights: [],
            };
        }

        // Apply composables in sequence
        const hasShape = kinds.some(k => ["group", "pivot", "chart"].includes(k));
        relation.hasShape ||= hasShape;
        if (hasShape) {
            delete relation.chart;
            delete relation.chartSorts;
        }
        if (calendarIndex >= 0) {
            const path = `tables.${tableId}.composables`;
            const duplicate = kinds.indexOf("calendar", calendarIndex + 1);
            if (duplicate >= 0) throw new DocumentValidationError(`${path}[${duplicate}]`, "a table may contain at most one calendar");
            if (hasShape) throw new DocumentValidationError(`${path}[${calendarIndex}]`, "a calendar cannot share a table with a shape");
            for (const [i, kind] of kinds.entries()) {
                if (["select", "sort", "break", "aggregate", "highlight"].includes(kind))
                    throw new DocumentValidationError(`${path}[${i}]`, `a calendar table cannot contain '${kind}'`);
            }
        }
        relation.ordered = ordered;
        const expressions = ordered ? new Map() : null;
        const operations = ordered ? orderedOperations(composables, kinds, tableId, expressions) : composables;
        for (const composable of operations) {
            const path = String(composable.kind).trim().toLowerCase() === "chart" || composable.sorts
                ? `tables.${tableId}.composables[${composables.indexOf(composable)}]` : null;
            await this.applyComposable(relation, composable, expressions, path);
        }
        relation.ignored = [];
        relation.sorts = relation.sorts.filter(s => {
            if (relation.schema.some(c => c.name.toUpperCase() === s.col.toUpperCase())) return true;
            relation.ignored.push({ kind: "sort", detail: `unknown column '${s.col}'` });
            return false;
        });
        if (!relation.sorts.length && relation.chartSorts) relation.sorts = relation.chartSorts;
        if (calendarIndex >= 0 && tableId === document.activeTable) {
            const spec = composables[calendarIndex];
            const path = `tables.${tableId}.composables[${calendarIndex}]`;
            const invalid = (field, message) => { throw new DocumentValidationError(`${path}.${field}`, message); };
            const column = (field, required) => {
                const name = spec[field];
                if (name == null && !required) return null;
                if (typeof name !== "string" || !name.trim()) invalid(field, `${field} requires a column`);
                const found = relation.schema.find(c => c.name.toUpperCase() === name.toUpperCase());
                if (!found) invalid(field, `unknown column '${name}'`);
                return found;
            };
            const start = column("start", true);
            const end = column("end", false);
            const title = column("title", true);
            const category = column("category", false);
            const policy = c => c.computed ? null : Object.entries(this.definition.columns || {})
                .find(([name]) => name.toUpperCase() === c.name.toUpperCase())?.[1];
            if (start.type !== "date" || policy(start)?.filterable === false || policy(start)?.sortable === false)
                invalid("start", "start must be a filterable and sortable date column");
            if (end && (end.type !== "date" || policy(end)?.filterable === false))
                invalid("end", "end must be a filterable date column");
            if (title.type === "other") invalid("title", "title must be a text, number, date or bool column");
            if (category && !["text", "number", "bool"].includes(category.type))
                invalid("category", "category must be a text, number or bool column");
            if (spec.layout != null && !["month", "week", "list"].includes(spec.layout))
                invalid("layout", "layout must be month, week or list");
            if (spec.weekStart != null && !["monday", "sunday"].includes(spec.weekStart))
                invalid("weekStart", "weekStart must be monday or sunday");

            relation.calendar = { start: start.name, end: end?.name };
            relation.visibleColumns = [...new Set([start, end, title, category].filter(Boolean).map(c => c.name))];
            relation.sorts = [...new Set([start.name, title.name])].map(col => ({ col, dir: "asc" }));
        }

        return relation;
    }

    async applyComposable(rel, comp, expressions, path) {
        const kind = String(comp.kind || "").trim().toLowerCase();

        switch (kind) {
            case "labels": {
                if (comp.labels) {
                    for (const [k, v] of Object.entries(comp.labels)) {
                        rel.labels[k.toUpperCase()] = v;
                        const col = rel.schema.find(c => c.name.toUpperCase() === k.toUpperCase());
                        if (col) col.label = v;
                    }
                }
                break;
            }

            case "formats": {
                if (comp.formats) {
                    for (const [k, v] of Object.entries(comp.formats)) {
                        rel.formats[k.toUpperCase()] = v;
                    }
                }
                break;
            }

            case "select": {
                if (Array.isArray(comp.columns)) {
                    rel.visibleColumns = comp.columns.map(c => c.trim());
                }
                break;
            }

            case "compute": {
                const rules = comp.computed || [];
                for (const rule of rules) {
                    if (rule.enabled === false) continue;
                    const source = expressions?.get(rule);
                    if (source) {
                        for (const name of source.references) {
                            if (!Object.hasOwn(rel.physicalColumns, name.toUpperCase()))
                                throw new DocumentValidationError(`${source.path}.expr`, `unknown column '${name}' at this transformation stage`);
                        }
                    }
                    const ast = source?.ast ?? parseExpression(rule.expr);
                    let emitted;
                    try {
                        emitted = emitSqlite(ast, rel.physicalColumns, rel.schema);
                    } catch (error) {
                        if (source && error instanceof ExprError)
                            throw new DocumentValidationError(`${source.path}.expr`, error.message);
                        throw error;
                    }
                    const compAlias = this.nextCol("__irc_comp_");
                    const relAlias = this.nextRel();

                    rel.querySql = `SELECT *, (${emitted.sql}) AS "${compAlias}" FROM (${rel.querySql}) AS ${relAlias}`;
                    rel.bindings.unshift(...emitted.bindings);
                    rel.physicalColumns[rule.id.toUpperCase()] = compAlias;
                    rel.schema.push({
                        name: rule.id,
                        label: rule.label || prettify(rule.id),
                        type: expressionType(ast, rel.schema),
                        computed: true,
                        formatSource: null,
                        pivotMetricId: null,
                    });
                }
                break;
            }

            case "filter": {
                const filters = comp.filters || [];
                for (const filter of filters) {
                    if (filter.enabled === false) continue;
                    const ast = parseExpression(filter.expr);
                    const { sql: filterSql, bindings: filterBindings } = emitSqlite(ast, rel.physicalColumns, rel.schema);
                    const relAlias = this.nextRel();

                    rel.querySql = `SELECT * FROM (${rel.querySql}) AS ${relAlias} WHERE (${filterSql})`;
                    rel.bindings.push(...filterBindings);
                }
                break;
            }

            case "sort": {
                if (Array.isArray(comp.sorts)) {
                    for (const [i, sort] of comp.sorts.entries()) {
                        const sortPath = `${path}.sorts[${i}]`;
                        if (typeof sort?.col !== "string" || !sort.col.trim())
                            throw new DocumentValidationError(`${sortPath}.col`, "a column is required");
                        const dir = sortDirection(sort.dir, `${sortPath}.dir`);
                        const nulls = sort.nulls == null ? null : String(sort.nulls).toLowerCase();
                        if (nulls !== null && nulls !== "first" && nulls !== "last")
                            throw new DocumentValidationError(`${sortPath}.nulls`, "nulls must be first or last");
                        rel.sorts.push({ col: sort.col, dir, nulls });
                    }
                }
                break;
            }

            case "break": {
                if (Array.isArray(comp.breaks)) {
                    rel.breaks.push(...comp.breaks);
                }
                break;
            }

            case "aggregate": {
                if (Array.isArray(comp.aggregates)) {
                    rel.aggregates.push(...comp.aggregates);
                }
                break;
            }

            case "highlight": {
                if (Array.isArray(comp.highlights)) {
                    rel.highlights.push(...comp.highlights);
                }
                break;
            }

            case "group": {
                const dimensions = comp.by || [];
                const metrics = comp.values || [];
                const relAlias = this.nextRel();

                const selectPieces = [];
                const groupByPieces = [];
                const newPhysical = {};
                const newSchema = [];

                for (const dim of dimensions) {
                    const phys = rel.physicalColumns[dim.toUpperCase()] || dim;
                    const alias = this.nextCol();
                    selectPieces.push(`"${phys}" AS "${alias}"`);
                    groupByPieces.push(`"${phys}"`);
                    newPhysical[dim.toUpperCase()] = alias;
                    const origCol = rel.schema.find(c => c.name.toUpperCase() === dim.toUpperCase());
                    newSchema.push({
                        name: dim,
                        label: origCol?.label || prettify(dim),
                        type: origCol?.type || "text",
                        computed: false,
                        formatSource: origCol?.formatSource || dim,
                        pivotMetricId: null,
                    });
                }

                // Implicit __count column
                const countAlias = this.nextCol();
                selectPieces.push(`COUNT(*) AS "${countAlias}"`);
                newPhysical["__COUNT"] = countAlias;
                newSchema.push({
                    name: "__count",
                    label: "Count",
                    type: "number",
                    computed: false,
                    formatSource: null,
                    pivotMetricId: null,
                });

                for (const metric of metrics) {
                    const phys = rel.physicalColumns[metric.col.toUpperCase()] || metric.col;
                    const alias = this.nextCol();
                    selectPieces.push(`${buildAggregateSql(metric.fn, `"${phys}"`)} AS "${alias}"`);
                    newPhysical[metric.id.toUpperCase()] = alias;
                    newSchema.push({
                        name: metric.id,
                        label: `${metric.fn.toUpperCase()}(${prettify(metric.col)})`,
                        type: "number",
                        computed: false,
                        formatSource: metric.col,
                        pivotMetricId: null,
                    });
                }

                const groupByClause = groupByPieces.length > 0 ? ` GROUP BY ${groupByPieces.join(", ")}` : "";
                rel.querySql = `SELECT ${selectPieces.join(", ")} FROM (${rel.querySql}) AS ${relAlias}${groupByClause}`;
                rel.physicalColumns = newPhysical;
                rel.schema = newSchema;
                rel.visibleColumns = null;
                break;
            }

            case "pivot": {
                const rowDims = comp.rows || [];
                const colDims = comp.cols || [];
                const metrics = comp.values || [];

                // Phase 1: Discover distinct column-dimension value combinations
                const colPhysList = colDims.map(c => `"${rel.physicalColumns[c.toUpperCase()] || c}"`);
                const probeSql = `SELECT DISTINCT ${colPhysList.join(", ")} FROM (${rel.querySql}) AS ir_pivot_probe ORDER BY ${colPhysList.join(", ")}`;
                const probeResult = this.db.query(probeSql, rel.bindings);

                // Phase 2: Build conditional aggregation matrix
                const selectPieces = [];
                const groupByPieces = [];
                const newPhysical = {};
                const newSchema = [];

                for (const rDim of rowDims) {
                    const phys = rel.physicalColumns[rDim.toUpperCase()] || rDim;
                    const alias = this.nextCol();
                    selectPieces.push(`"${phys}" AS "${alias}"`);
                    groupByPieces.push(`"${phys}"`);
                    newPhysical[rDim.toUpperCase()] = alias;
                    const origCol = rel.schema.find(c => c.name.toUpperCase() === rDim.toUpperCase());
                    newSchema.push({
                        name: rDim,
                        label: origCol?.label || prettify(rDim),
                        type: origCol?.type || "text",
                        computed: false,
                        formatSource: origCol?.formatSource || rDim,
                        pivotMetricId: null,
                    });
                }

                const pivotBindings = [];
                let cellIndex = 0;

                for (const rowValObj of probeResult.rows) {
                    const colVals = probeResult.columns.map(colName => rowValObj[colName]);
                    const condParts = [];
                    const conditionBindings = [];

                    for (let idx = 0; idx < colDims.length; idx++) {
                        const phys = rel.physicalColumns[colDims[idx].toUpperCase()] || colDims[idx];
                        const val = colVals[idx];
                        if (val === null || val === undefined) {
                            condParts.push(`"${phys}" IS NULL`);
                        } else {
                            condParts.push(`"${phys}" = ?`);
                            conditionBindings.push(val);
                        }
                    }

                    const predicate = condParts.join(" AND ");
                    const valLabelParts = colVals.map(v => v === null ? "(null)" : String(v)).join(" - ");

                    for (const metric of metrics) {
                        const phys = rel.physicalColumns[metric.col.toUpperCase()] || metric.col;
                        const cellColName = `p_${cellIndex++}_${metric.id}`;
                        const alias = this.nextCol();

                        selectPieces.push(`MAX(CASE WHEN ${predicate} THEN "${phys}" END) AS "${alias}"`);
                        pivotBindings.push(...conditionBindings);
                        newPhysical[cellColName.toUpperCase()] = alias;
                        newSchema.push({
                            name: cellColName,
                            label: `${valLabelParts} (${metric.fn.toUpperCase()})`,
                            type: "number",
                            computed: false,
                            formatSource: metric.col,
                            pivotMetricId: metric.id,
                        });
                    }
                }

                const relAlias = this.nextRel();
                const groupByClause = groupByPieces.length > 0 ? ` GROUP BY ${groupByPieces.join(", ")}` : "";
                rel.querySql = `SELECT ${selectPieces.join(", ")} FROM (${rel.querySql}) AS ${relAlias}${groupByClause}`;
                rel.bindings.unshift(...pivotBindings);
                rel.physicalColumns = newPhysical;
                rel.schema = newSchema;
                rel.visibleColumns = null;
                break;
            }

            case "chart": {
                const source = name => typeof name === "string" && rel.schema.find(c => c.name.toUpperCase() === name.toUpperCase());
                const optionalLabel = ["scatter", "bubble", "kpi"].includes(comp.type.toLowerCase());
                if (comp.label == null ? !optionalLabel : !comp.label.trim())
                    throw new DocumentValidationError(`${path}.label`, "a chart stage requires a label column");
                const label = source(comp.label);
                if (comp.label != null && !label) throw new DocumentValidationError(`${path}.label`, `unknown chart label column '${comp.label}'`);
                if (label?.type === "other")
                    throw new DocumentValidationError(`${path}.label`, `other column '${label.name}' cannot label a chart (text, number, date, or bool required)`);
                const series = source(comp.series);
                if (comp.series != null && !series)
                    throw new DocumentValidationError(`${path}.series`, `unknown chart series column '${comp.series}'`);
                if (series && series === label)
                    throw new DocumentValidationError(`${path}.series`, "series must differ from the label");
                if (series?.type === "other")
                    throw new DocumentValidationError(`${path}.series`, "series requires a text, number, date or bool column");
                const metrics = comp.values.map(({ id, col, fn }, i) => {
                    const metricPath = `${path}.values[${i}]`;
                    if (source(id)) throw new DocumentValidationError(`${metricPath}.id`, `metric id '${id}' shadows a schema column`);
                    const input = source(col);
                    if (col != null && !input) throw new DocumentValidationError(`${metricPath}.col`, `unknown chart value column '${col}'`);
                    if (input && fn != null && !CHART_AGGREGATE_FUNCTIONS[input.type]?.some(f => f.toLowerCase() === fn.toLowerCase()))
                        throw new DocumentValidationError(`${metricPath}.col`, `chart values must be numeric: '${fn}' of ${input.type} column '${input.name}' does not produce a number`);
                    if (input && fn == null && input.type !== "number")
                        throw new DocumentValidationError(`${metricPath}.col`, `charting one point per row requires a number value column; '${input.name}' is ${input.type}`);
                    return { id, input, fn };
                });

                if (comp.bucket != null && !["day", "week", "month", "quarter", "year"].includes(comp.bucket))
                    throw new DocumentValidationError(`${path}.bucket`, "bucket must be day, week, month, quarter or year");
                if (comp.bucket != null && label.type !== "date")
                    throw new DocumentValidationError(`${path}.bucket`, "bucket requires a date label");
                if (comp.weekStart != null && comp.bucket !== "week")
                    throw new DocumentValidationError(`${path}.weekStart`, "weekStart requires a week bucket");
                if (comp.weekStart != null && !["monday", "sunday"].includes(comp.weekStart))
                    throw new DocumentValidationError(`${path}.weekStart`, "weekStart must be monday or sunday");

                const physical = col => `"${rel.physicalColumns[col.name.toUpperCase()]}"`;
                const dimensions = [label, series].filter(Boolean);
                const groups = dimensions.map(physical);
                if (comp.bucket) {
                    const alias = this.nextCol();
                    const bucket = dateBucketSql(comp.bucket, groups[0], comp.weekStart);
                    rel.querySql = `SELECT *, ${bucket} AS "${alias}" FROM (${rel.querySql}) AS ${this.nextRel()}`;
                    groups[0] = `"${alias}"`;
                }
                const ranks = [];
                const projections = [];
                const output = [];
                const aliases = {};
                const project = (expression, column) => {
                    const alias = this.nextCol();
                    projections.push(`${expression} AS "${alias}"`);
                    aliases[column.name.toUpperCase()] = alias;
                    output.push(column);
                };
                dimensions.forEach((column, i) => project(groups[i], { ...column, formatSource: column.formatSource || column.name }));
                for (const { id, input, fn } of metrics) {
                    const value = input && physical(input);
                    const token = fn?.toLowerCase();
                    let expression;
                    if (!input) expression = "COUNT(*)";
                    else if (!fn) expression = value;
                    else if (token === "median") {
                        const partition = groups.length ? "PARTITION BY " + groups.join(", ") : "";
                        const rank = this.nextCol(), count = this.nextCol();
                        ranks.push(`ROW_NUMBER() OVER (${partition ? partition + " " : ""}ORDER BY ${value} IS NULL, ${value}) AS "${rank}"`,
                            `COUNT(${value}) OVER (${partition}) AS "${count}"`);
                        expression = `AVG(CASE WHEN "${rank}" IN (("${count}" + 1) / 2, ("${count}" + 2) / 2) THEN ${value} END)`;
                    } else expression = buildAggregateSql(fn, value);
                    const isCount = token === "count" || token === "countdistinct";
                    project(expression, {
                        name: id, label: !input ? "Count" : fn ? `${prettify(fn)}(${input.label})` : input.label,
                        type: "number", computed: !fn && Boolean(input?.computed),
                        formatSource: isCount ? null : input.formatSource || input.name, pivotMetricId: null,
                    });
                }
                if (ranks.length)
                    rel.querySql = `SELECT *, ${ranks.join(", ")} FROM (${rel.querySql}) AS ${this.nextRel()}`;
                const groupBy = metrics[0].fn && groups.length ? " GROUP BY " + groups.join(", ") : "";
                rel.querySql = `SELECT ${projections.join(", ")} FROM (${rel.querySql}) AS ${this.nextRel()}${groupBy}`;
                rel.physicalColumns = aliases;
                rel.schema = output;
                rel.visibleColumns = null;
                rel.chart = { path, type: comp.type.toLowerCase(), stacked: comp.stack === "stacked",
                    label: label?.name, series: series?.name, metrics: metrics.map(m => m.id) };

                const dir = sortDirection(comp.sort?.dir, `${path}.sort.dir`);
                const by = String(comp.sort?.by ?? "label").toLowerCase();
                if (by !== "value" && by !== "label")
                    throw new DocumentValidationError(`${path}.sort.by`, `chart sort must be by 'label' or 'value', got '${comp.sort.by}'`);
                rel.chartSorts = !label ? [] : by === "value"
                    ? [{ col: metrics[0].id, dir }, { col: label.name, dir: "asc" }]
                    : [{ col: label.name, dir }, ...(series ? [{ col: series.name, dir: "asc" }] : [])];
                break;
            }

            default:
                break;
        }
    }
}
