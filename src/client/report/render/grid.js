// Grid renderer: builds headers with sort indicators and column menus, data rows with control-break
// groups, per-group aggregates, highlights, and grand totals. It reads controller state but performs no fetching.

import { Fragment, h } from "preact";
import { grid as styles } from "../../.generated/styles.js";
import { mount, unmountWithin } from "../../core/preact-mount.js";
import { translate } from "../../core/localization.js";
import { columnSortable, headerLabelHidden, labelOf } from "../schema.js";
import { tableContext } from "../table.js";
import { composableLocations, normalizedHighlightRules } from "../state.js";
import { formatAgg, formatInteger, fnLabel, hasFraction, parseReportNumber, FN_ORDER } from "./format.js";
import { cellText, formatForColumn, renderColumnValue, renderTextValue } from "./column-renderers.js";
import { activeEditLink, renderEditCell } from "./edit-link.js";
import { headerMenuAvailable, openHeaderMenu } from "../menus.js";
import { columnClasses } from "../classes.js";
import { alignmentStyle, presentationStyle } from "./presentation.js";
import { emptyMessage, presentColumn } from "../embedding.js";

/**
 * Rebuilds the result table from the latest query response and active presentation instructions.
 *
 * @param {object} w - The report controller containing state, schema, formats, localization, and the latest result.
 * @param {HTMLTableElement} table - The mounted result table whose head and body will be replaced.
 * @returns {void} No value.
 *
 * Side effects: replaces table contents and creates handlers for column menus, edit links, and row actions.
 */
export function renderGrid(w, table) {
    const result = w.lastResult && { ...w.lastResult, columns: w.lastResult.columns.map(column => presentColumn(w, column)) };
    if (!result) { unmountWithin(w, table); return; }
    const ctx = tableContext(w);
    const mode = ctx.mode;
    // The definition's edit pencil leads every grid row. One synthetic cell in front of the
    // data columns. Every index and colSpan below carries the offset.
    const editLink = activeEditLink(w, mode);
    const cellOffset = editLink ? 1 : 0;
    const requestedBreaks = ctx.node(w.doc, "break")?.breaks ?? [];
    const breaks = requestedBreaks.map(name =>
        result.columns.find(column => column.name.toLowerCase() === name.toLowerCase())?.name ?? name);
    const breakNames = new Set(breaks);
    // A control-break dimension lives in the heading, not in every detail row.
    const columns = breaks.length
        ? result.columns.filter(column => !breakNames.has(column.name))
        : result.columns;

    // Per-column display settings from the doc's formats map. Styles go inline on the cells;
    // highlights are applied later and deliberately win over them.
    const formats = new Map(result.columns.map(col => [col.name, formatForColumn(w, col)]));
    const columnSettings = columns.map(col => {
        const format = formats.get(col.name);
        const classes = [col.type === "number" ? "ir-num" : "", ...columnClasses(format?.classes)].filter(Boolean).join(" ");
        return { col, format: format ?? {}, classes, align: alignmentStyle(format),
            cellClasses: [classes, col.type === "date" ? styles.date : ""].filter(Boolean).join(" "),
            cellStyle: format ? presentationStyle(format) : undefined };
    });

    // Protocol contract: labels resolve client-side: the active table's universe already
    // layered its own labels over source labels and rebuilt synthetic metric captions, so the
    // response's neutral label is only the last resort.
    const tableColumnByName = new Map(ctx.columns.map(c => [c.name.toLowerCase(), presentColumn(w, c)]));
    const displayLabel = col =>
        tableColumnByName.get(col.name.toLowerCase())?.label ?? col.label;

    // Protocol contract: header. Sort indicators come from the active table's terminal Sort
    // node. A sort the server strips (definition-restricted column in a stale document) must
    // not draw its glyph, so restricted entries drop out of the indicator map.
    const activeSorts = (ctx.node(w.doc, "sort")?.sorts ?? [])
        .filter(s => columnSortable(w, s.col));
    const sortOrd = new Map(activeSorts.map((s, i) => [s.col.toLowerCase(), { dir: s.dir ?? "asc", ord: i + 1 }]));
    const menuAvailable = headerMenuAvailable(w, mode);
    const headers = columnSettings.map(({ col, classes, align }) => {
        const s = sortOrd.get(col.name.toLowerCase());
        const hideLabel = headerLabelHidden(w, col.name);
        const label = displayLabel(col);
        const inner = h("span", { class: styles.heading },
            hideLabel ? null : label,
            s && h("span", { class: styles.sortDirection, "aria-hidden": "true" }, s.dir === "desc" ? "▼" : "▲"),
            s && activeSorts.length > 1 && h("span", { class: styles.sortOrder, "aria-hidden": "true" }, s.ord));
        return h("th", { key: col.name, class: [classes, menuAvailable ? styles.menu : ""].filter(Boolean).join(" ") || undefined,
            scope: "col", style: align, "aria-sort": s ? (s.dir === "desc" ? "descending" : "ascending") : undefined,
            "aria-label": hideLabel && !menuAvailable ? label : undefined },
            menuAvailable ? h("button", { type: "button", class: styles.headerButton, "aria-haspopup": "menu", "aria-expanded": "false",
                "aria-label": hideLabel ? label : undefined, onClick: event => openHeaderMenu(w, col.name, event.currentTarget) }, inner) : inner);
    });

    // Body: data rows with break groups, per-group aggregate rows, highlights.
    // Exact integers arrive as strings. Keep their digits intact when matching SQLite real values.
    const numericBreaks = new Set(result.columns.filter(c => c.type === "number").map(c => c.name));
    const keyOf = source => JSON.stringify(breaks.map(name => {
        const value = source[name];
        if (!numericBreaks.has(name) || typeof value !== "number") return value ?? null;
        return Number.isInteger(value) ? BigInt(value).toString() : String(value);
    }));
    const totalsByKey = new Map((result.breakTotals ?? []).map(bt => [keyOf(bt.key), bt]));

    // Protocol contract: columns whose page values include fractions format uniformly as
    // decimals. Derived over the full response so break columns share the page-wide rule.
    const decimalCols = new Set(result.columns
        .filter(c => c.type === "number"
            && result.rows.some(r => hasFraction(r[c.name])))
        .map(c => c.name));

    // Break headings carry the group's value, so it formats exactly like a cell of that column
    // would, with the same mask and decimal rule.
    const breakColumns = new Map(result.columns.map(c => [c.name, c]));
    const breakText = (row, name) => {
        const value = row[name];
        if (value === null || value === undefined) return translate(w, "grid.blank");
        const col = breakColumns.get(name);
        return col
            ? renderTextValue(w, row, col, decimalCols.has(name), formats.get(name) ?? {})
            : String(value);
    };

    // Protocol contract: repeated Highlight nodes form one semantic priority set. Normalize
    // every declaration first so disabled rules retain their stable slots, then exclude them
    // from execution. Sorting returned hits here makes visual precedence independent of both
    // composable storage order and response order.
    const highlightRules = composableLocations(w.doc)
        .filter(location => location.participates
            && String(location.composable?.kind ?? "").trim().toLowerCase() === "highlight")
        .flatMap(location => location.composable?.highlights ?? []);
    const executableHighlights = normalizedHighlightRules(highlightRules)
        .filter(entry => entry.rule?.enabled !== false);
    const highlightById = new Map(executableHighlights.map((entry, order) => [
        String(entry.rule?.id ?? "").toLowerCase(),
        { order, style: entry.rule?.style ?? {} },
    ]));
    const hitsByRow = new Map();
    for (const hit of result.highlights ?? []) {
        const rule = highlightById.get(String(hit.id ?? "").toLowerCase());
        if (!rule) continue;
        if (!hitsByRow.has(hit.row)) hitsByRow.set(hit.row, []);
        hitsByRow.get(hit.row).push({ hit, rule });
    }

    const aggRows = (aggregates, cls) => FN_ORDER
        .filter(fn => Object.values(aggregates ?? {}).some(byFn => fn in byFn))
        .map(fn => h("tr", { class: cls },
            editLink && h("td", { class: styles.editCell }),
            columnSettings.map(({ col, classes, align, format }, idx) => {
                const has = aggregates[col.name] && fn in aggregates[col.name];
                const isCount = fn === "count" || fn === "countDistinct";
                const type = isCount || fn === "sum" || fn === "avg" || fn === "median" ? "number" : col.type;
                const text = has ? formatAgg(aggregates[col.name][fn], type, isCount ? null : format.mask, w) : "";
                return h("td", { key: col.name, class: classes || undefined, style: align },
                    idx === 0 && h("span", { class: styles.aggregateFunction }, `${fnLabel(w, fn)}:`),
                    idx === 0 && has ? " " : null, text);
            })));

    const bodyRows = [];
    let currentKey = null;
    const closeGroup = () => {
        if (currentKey === null) return;
        const bt = totalsByKey.get(currentKey);
        if (bt && Object.keys(bt.aggregates ?? {}).length) bodyRows.push(...aggRows(bt.aggregates, "ir-break-total"));
    };

    for (const [r, row] of result.rows.entries()) {
        if (breaks.length) {
            const key = keyOf(row);
            if (key !== currentKey) {
                closeGroup();
                const bt = totalsByKey.get(key);
                const label = breaks.map(b => {
                    const columnLabel = tableColumnByName.get(b.toLowerCase())?.label ?? labelOf(w, b);
                    return `${columnLabel}: ${breakText(row, b)}`;
                }).join("  ·  ");
                bodyRows.push(h("tr", { class: "ir-break-header" },
                    h("td", { colSpan: Math.max(columns.length, 1) + cellOffset },
                        h("span", {}, label),
                        bt ? h("span", { class: styles.breakCount }, translate(w,
                            parseReportNumber(bt.rows)?.eq(1) ? "break.oneRow" : "break.rows",
                            { count: formatInteger(bt.rows, w) })) : null)));
                currentKey = key;
            }
        }
        if (!columns.length) continue;
        // Row highlights override column presentation; cell highlights then override the row.
        const hits = hitsByRow.get(r);
        let rowStyle;
        const cellStyles = hits ? new Map() : null;
        if (hits) {
            hits.sort((left, right) => left.rule.order - right.rule.order);
            for (const { hit, rule } of hits) {
                const name = hit.col?.toLowerCase();
                const style = name ? cellStyles.get(name) ?? {} : rowStyle ?? {};
                if (rule.style.bg) style.backgroundColor = rule.style.bg;
                if (rule.style.fg) style.color = rule.style.fg;
                if (name) cellStyles.set(name, style);
                else rowStyle = style;
            }
        }
        // The pencils would otherwise all have one name. The first value the row shows tells them apart.
        let rowName = "";
        if (editLink)
            columnSettings.some(({ col, format }) => rowName = cellText(w, row, col, decimalCols.has(col.name), format).trim());
        bodyRows.push(h("tr", { key: r, class: "ir-row" },
            editLink && valueCell(null, styles.editCell, rowStyle, renderEditCell(editLink, row, w, rowName)),
            columnSettings.map(({ col, format, cellClasses, cellStyle }) => {
                const highlight = cellStyles?.get(col.name.toLowerCase());
                const style = rowStyle || highlight ? { ...cellStyle, ...rowStyle, ...highlight } : cellStyle;
                return valueCell(col.name, cellClasses, style,
                    renderColumnValue(w, row, col, decimalCols.has(col.name), format));
            })));
    }
    if (!result.breakContinues) closeGroup();

    // Invariant: report-level aggregates describe the whole filtered set, so render them only
    // where that set logically ends, never at the end of an intermediate page.
    const total = parseReportNumber(result.totalRows) ?? parseReportNumber(0);
    const { index = 1, size = 0 } = result.page ?? {};
    const atLogicalEnd = total.eq(0)
        || size === 0
        || (result.rows.length > 0 && parseReportNumber(index).times(size).gte(total));
    if (atLogicalEnd && Object.keys(result.aggregates ?? {}).length)
        bodyRows.push(...aggRows(result.aggregates, "ir-grand-total"));

    if (!result.rows.length)
        bodyRows.push(h("tr", { class: styles.empty },
            h("td", { colSpan: Math.max(columns.length, 1) + cellOffset }, emptyMessage(w))));

    mount(w, table, h(Fragment, {},
        h("thead", {}, h("tr", {}, editLink && h("th", { class: styles.editHeading, scope: "col",
            "aria-label": editLink.label ?? translate(w, "grid.edit") }), headers)),
        h("tbody", { class: styles.body }, bodyRows)));
}

/** Hands a detached renderer node its own cell. Text cells stay entirely under Preact ownership. */
function valueCell(name, classes, style, value) {
    const props = { key: name === null ? "edit-text" : "text:" + name, class: classes || undefined, style };
    if (typeof value === "string") return h("td", props, value);
    // A change of content kind replaces the cell, including children owned by the renderer.
    props.key = name === null ? "edit-node" : "node:" + name;
    props.ref = cell => { if (cell) cell.replaceChildren(value); };
    return h("td", props);
}
