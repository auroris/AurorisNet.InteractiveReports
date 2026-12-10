// Composable table compiler and SQL query generator for SQLite WASM.
// Compiles the named-table relation graph, composables (compute, filter, group, pivot, chart, etc.),
// toolbar search, sorts, and terminal queries (page rows, count, aggregates, break totals, highlights).

import { ExprError, parseExpression } from "./expressions/parser.js";
import { emitSqlite, escapeLikePattern, expressionType } from "./expressions/emitter.js";
import { prettify } from "./schema.js";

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

    if (req.range != null) state.range = req.range;
    return state;
}

/** A path-specific calendar diagnostic safe to display alongside localized validation text. */
export class CalendarValidationError extends Error {}

/**
 * Counts authored computations on the active path, including disabled rules, before parsing expressions.
 * @param {object} document The report being compiled for a calendar.
 */
function validateCalendarComputeBudget(document) {
    const ancestry = [];
    const visited = new Set();
    let tableId = document.activeTable;
    while (tableId && tableId.toLowerCase() !== "definition") {
        const table = document.tables[tableId];
        if (!table) throw new Error(`Unknown table '${tableId}' in report document.`);
        if (visited.has(tableId)) {
            const parent = ancestry.at(-1);
            throw new CalendarValidationError(`tables.${parent}.from: table delegation contains a cycle at '${tableId}'`);
        }
        visited.add(tableId);
        ancestry.push(tableId);
        tableId = table.from;
    }

    let total = 0;
    const message = "at most 20 computed columns per report state";
    for (const id of ancestry.reverse()) {
        const paths = [];
        for (const [i, comp] of (document.tables[id].composables || []).entries()) {
            if (String(comp.kind).trim().toLowerCase() !== "compute") continue;
            const path = `tables.${id}.composables[${i}].computed`;
            const count = comp.computed?.length || 0;
            if (count > 20) throw new CalendarValidationError(`${path}: ${message}`);
            total += count;
            paths.push(path);
        }
        if (total > 20) throw new CalendarValidationError(`${paths.sort()[0]}: ${message}`);
    }
}

/**
 * Orders the contributing table's shape, computed dependencies and filters before calendar projection.
 * @param {Array<object>} composables Authored operations in document order.
 * @param {string[]} kinds Canonical kind for each composable.
 * @param {string} tableId Owning table id for computed-column diagnostics.
 * @param {Map<object, object>} expressions Receives each rule’s parsed expression and original document path.
 * @returns {Array<object>} Operations over the relation feeding the calendar.
 */
function calendarOperations(composables, kinds, tableId, expressions) {
    const pending = new Map();
    for (const [i, comp] of composables.entries()) {
        if (kinds[i] !== "compute") continue;
        for (const [j, rule] of (comp.computed || []).entries()) {
            if (rule.enabled === false) continue;
            const id = rule.id.toUpperCase();
            const path = `tables.${tableId}.composables[${i}].computed[${j}]`;
            if (pending.has(id))
                throw new CalendarValidationError(`${path}.id: duplicate computed column id '${rule.id}'`);
            const references = new Set();
            try {
                const ast = parseExpression(rule.expr);
                collectReferences(ast, references);
                expressions.set(rule, { ast, path, references });
            } catch (error) {
                if (error instanceof ExprError) throw new CalendarValidationError(`${path}.expr: ${error.message}`);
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
            throw new CalendarValidationError(`${unresolved[0].path}.expr: computed column dependency cycle involves ${ids}`);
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
    constructor(db, definition, discoveredSchema) {
        this.db = db;
        this.definition = definition;
        this.discoveredSchema = discoveredSchema;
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
     * @returns {Promise<object>} Compiled table relation metadata
     */
    async compileTable(tableId, document) {
        const table = document.tables[tableId];
        if (!table) {
            throw new Error(`Unknown table '${tableId}' in report document.`);
        }

        const activeCalendar = document.tables[document.activeTable]?.composables?.some(
            c => String(c.kind).trim().toLowerCase() === "calendar");
        if (activeCalendar && tableId === document.activeTable) validateCalendarComputeBudget(document);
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
            const querySql = `SELECT ${cols.join(", ")} FROM (${this.definition.sql}) AS ir_base`;
            relation = {
                querySql,
                bindings: [],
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
            const parent = await this.compileTable(from, document);
            relation = {
                querySql: parent.querySql,
                bindings: [...parent.bindings],
                schema: parent.schema.map(c => ({ ...c })),
                physicalColumns: { ...parent.physicalColumns },
                formats: { ...parent.formats },
                labels: { ...parent.labels },
                hasShape: parent.hasShape,
                visibleColumns: parent.visibleColumns ? [...parent.visibleColumns] : null,
                sorts: [],
                breaks: [],
                aggregates: [],
                highlights: [],
            };
        }

        // Apply composables in sequence
        const composables = table.composables || [];
        const kinds = composables.map(c => String(c.kind).trim().toLowerCase());
        const calendarIndex = kinds.indexOf("calendar");
        const hasShape = kinds.some(k => ["group", "pivot", "chart"].includes(k));
        relation.hasShape ||= hasShape;
        if (calendarIndex >= 0) {
            const path = `tables.${tableId}.composables`;
            const duplicate = kinds.indexOf("calendar", calendarIndex + 1);
            if (duplicate >= 0) throw new CalendarValidationError(`${path}[${duplicate}]: a table may contain at most one calendar`);
            if (hasShape) throw new CalendarValidationError(`${path}[${calendarIndex}]: a calendar cannot share a table with a shape`);
            for (const [i, kind] of kinds.entries()) {
                if (["select", "sort", "break", "aggregate", "highlight"].includes(kind))
                    throw new CalendarValidationError(`${path}[${i}]: a calendar table cannot contain '${kind}'`);
            }
        }
        const expressions = activeCalendar ? new Map() : null;
        const operations = activeCalendar ? calendarOperations(composables, kinds, tableId, expressions) : composables;
        for (const composable of operations) await this.applyComposable(relation, composable, expressions);
        if (calendarIndex >= 0 && tableId === document.activeTable) {
            const spec = composables[calendarIndex];
            const path = `tables.${tableId}.composables[${calendarIndex}]`;
            const invalid = (field, message) => { throw new CalendarValidationError(`${path}.${field}: ${message}`); };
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

    async applyComposable(rel, comp, expressions) {
        const kind = String(comp.kind || "").toLowerCase();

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
                                throw new CalendarValidationError(`${source.path}.expr: unknown column '${name}' at this transformation stage`);
                        }
                    }
                    const ast = source?.ast ?? parseExpression(rule.expr);
                    let emitted;
                    try {
                        emitted = emitSqlite(ast, rel.physicalColumns, rel.schema);
                    } catch (error) {
                        if (source && error instanceof ExprError)
                            throw new CalendarValidationError(`${source.path}.expr: ${error.message}`);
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
                    rel.sorts.push(...comp.sorts);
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

                    for (let idx = 0; idx < colDims.length; idx++) {
                        const phys = rel.physicalColumns[colDims[idx].toUpperCase()] || colDims[idx];
                        const val = colVals[idx];
                        if (val === null || val === undefined) {
                            condParts.push(`"${phys}" IS NULL`);
                        } else {
                            condParts.push(`"${phys}" = ?`);
                            pivotBindings.push(val);
                        }
                    }

                    const predicate = condParts.join(" AND ");
                    const valLabelParts = colVals.map(v => v === null ? "(null)" : String(v)).join(" - ");

                    for (const metric of metrics) {
                        const phys = rel.physicalColumns[metric.col.toUpperCase()] || metric.col;
                        const cellColName = `p_${cellIndex++}_${metric.id}`;
                        const alias = this.nextCol();

                        selectPieces.push(`MAX(CASE WHEN ${predicate} THEN "${phys}" END) AS "${alias}"`);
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
                rel.bindings.push(...pivotBindings);
                rel.physicalColumns = newPhysical;
                rel.schema = newSchema;
                rel.visibleColumns = null;
                break;
            }

            case "chart": {
                const labelCol = comp.label;
                const valueCol = comp.value;
                const fn = comp.fn;
                const relAlias = this.nextRel();

                const labelPhys = rel.physicalColumns[labelCol.toUpperCase()] || labelCol;
                const labelAlias = this.nextCol();
                const metricAlias = this.nextCol();

                const metricBaseName = !valueCol ? "__count" : fn ? "v0" : valueCol;
                const metricCol = String(labelCol).toUpperCase() === String(metricBaseName).toUpperCase()
                    ? `${metricBaseName}_metric`
                    : metricBaseName;

                const newPhysical = {
                    [labelCol.toUpperCase()]: labelAlias,
                    [metricCol.toUpperCase()]: metricAlias,
                };

                let querySql;
                if (fn) {
                    if (!valueCol) {
                        querySql = `SELECT "${labelPhys}" AS "${labelAlias}", COUNT(*) AS "${metricAlias}" FROM (${rel.querySql}) AS ${relAlias} GROUP BY "${labelPhys}"`;
                    } else {
                        const valPhys = rel.physicalColumns[valueCol.toUpperCase()] || valueCol;
                        querySql = `SELECT "${labelPhys}" AS "${labelAlias}", ${buildAggregateSql(fn, `"${valPhys}"`)} AS "${metricAlias}" FROM (${rel.querySql}) AS ${relAlias} GROUP BY "${labelPhys}"`;
                    }
                } else {
                    const valPhys = rel.physicalColumns[valueCol.toUpperCase()] || valueCol;
                    querySql = `SELECT "${labelPhys}" AS "${labelAlias}", "${valPhys}" AS "${metricAlias}" FROM (${rel.querySql}) AS ${relAlias}`;
                }

                rel.querySql = querySql;
                rel.physicalColumns = newPhysical;

                const origLabelCol = rel.schema.find(c => c.name.toUpperCase() === labelCol.toUpperCase());
                const valOrigCol = valueCol ? rel.schema.find(c => c.name.toUpperCase() === valueCol.toUpperCase()) : null;
                const fnLower = fn ? String(fn).toLowerCase() : null;
                const isCount = !valueCol || fnLower === "count" || fnLower === "countdistinct";
                const isMinMax = fnLower === "min" || fnLower === "max";
                const metricLabel = !valueCol
                    ? "Count"
                    : fn
                        ? `${prettify(fn)}(${valOrigCol?.label || prettify(valueCol)})`
                        : (valOrigCol?.label || prettify(valueCol));
                const metricType = isCount
                    ? "number"
                    : isMinMax
                        ? (valOrigCol?.type || "number")
                        : "number";

                rel.schema = [
                    {
                        name: labelCol,
                        label: origLabelCol?.label || prettify(labelCol),
                        type: origLabelCol?.type || "text",
                        computed: Boolean(origLabelCol?.computed),
                        formatSource: origLabelCol?.formatSource || labelCol,
                        pivotMetricId: null,
                    },
                    {
                        name: metricCol,
                        label: metricLabel,
                        type: metricType,
                        computed: false,
                        formatSource: isCount ? null : (valOrigCol?.formatSource || valueCol),
                        pivotMetricId: null,
                    },
                ];
                rel.visibleColumns = null;

                if (comp.sort && (!rel.sorts || rel.sorts.length === 0)) {
                    const sortDir = String(comp.sort.dir || "asc").toLowerCase();
                    if (comp.sort.by === "value") {
                        rel.sorts = [
                            { col: metricCol, dir: sortDir },
                            { col: labelCol, dir: "asc" },
                        ];
                    } else {
                        rel.sorts = [
                            { col: labelCol, dir: sortDir },
                        ];
                    }
                }
                break;
            }

            default:
                break;
        }
    }
}
