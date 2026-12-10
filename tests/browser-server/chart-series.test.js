import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDb, InteractiveReportServer } from "../../src/browser-server/index.js";

/** A shared label plus null series exercises distinct counts and even/odd groups. */
async function chartData(t, limits = {}) {
    const db = await createSqliteDb();
    t.after(() => db.close());
    db.exec(`CREATE TABLE facts (LABEL TEXT, SERIES TEXT, N REAL);
        INSERT INTO facts VALUES ('B', 'Y', 5), ('A', 'X', 10), ('A', 'X', 30),
            ('A', 'Y', 1), ('A', 'Y', 3), ('A', 'Y', 90), ('B', NULL, 7);`);
    const server = new InteractiveReportServer(db);
    server.registerReport({ name: "facts", sql: "SELECT LABEL, SERIES, N, X'01' AS RAW FROM facts", ...limits });
    return { db, server };
}

const count = { id: "ir2", fn: "count" };
const median = { id: "ir1", col: "N", fn: "median" };
const chart = { kind: "chart", type: "bar", label: "label", values: [median] };
const state = (shape, ...extra) => ({ activeTable: "points", tables: { points: { from: "definition", composables: [shape, ...extra] } } });

test("chart series and multiple metrics retain role order, exact medians and labels in exports", async t => {
    const { server, db } = await chartData(t);
    const doc = state({ ...chart }, { kind: "labels", labels: { ir1: "Midpoint" } },
        { kind: "formats", formats: { ir1: { mask: "0.00" } } },
        { kind: "sort", sorts: [{ col: "ir1", dir: "desc" }] });
    const initial = await server.createCsvExport("facts", doc);
    const shape = doc.tables.points.composables[0];
    shape.values = [count, median, { id: "ir3", col: "N", fn: "sum" }];
    const result = await server.query("facts", doc);
    assert.deepEqual(result.columns.map(c => c.name), ["LABEL", "ir2", "ir1", "ir3"]);
    assert.deepEqual(result.rows, [{ LABEL: "A", ir2: 5, ir1: 10, ir3: 134 }, { LABEL: "B", ir2: 2, ir1: 6, ir3: 12 }]);
    assert.match(initial.content, /Midpoint/);
    assert.match((await server.createCsvExport("facts", doc)).content, /A,5,10\.00,134/);
    const html = await server.createHtmlExport("facts", doc);
    assert.match(html, />Midpoint<\/th>/);
    assert.match(html, />10\.00<\/td>/);

    shape.series = "series"; shape.values = [median];
    const query = db.query.bind(db);
    let statements = 0;
    db.query = (...args) => { statements++; return query(...args); };
    const series = await server.query("facts", doc);
    assert.equal(statements, 2, "only the page and existing total-row query are needed");
    assert.deepEqual(series.columns.map(c => c.name), ["LABEL", "SERIES", "ir1"]);
    assert.deepEqual(series.rows, [
        { LABEL: "A", SERIES: "X", ir1: 20 }, { LABEL: "B", SERIES: null, ir1: 7 },
        { LABEL: "B", SERIES: "Y", ir1: 5 }, { LABEL: "A", SERIES: "Y", ir1: 3 },
    ]);
    doc.tables.points.composables.push({ kind: "select", columns: ["IR1", "missing", "series", "ir1", "LABEL"] });
    const selected = await server.query("facts", doc);
    assert.deepEqual(selected.columns.map(c => c.name), ["ir1", "SERIES", "LABEL"]);
    assert.match((await server.createCsvExport("facts", doc)).content.trimStart(), /^Midpoint,Series,Label/);
    doc.tables.points.composables.at(-1).columns = ["missing"];
    assert.deepEqual((await server.query("facts", doc)).columns.map(c => c.name), ["LABEL", "SERIES", "ir1"]);
});

test("chart field policies and numeric metric errors report the authored position", async t => {
    const { server } = await chartData(t);
    for (const [fields, path, message] of [
        [{ values: Array.from({ length: 9 }, (_, i) => ({ id: "ir" + (i + 1), fn: "count" })) }, "values", "a chart requires from 1 to 8 metrics"],
        [{ type: "pie", values: [median, count] }, "values", "a pie chart requires exactly one metric"],
        [{ type: "pie", series: "SERIES" }, "series", "a pie chart cannot have a series"],
        [{ series: "SERIES", values: [median, count] }, "series", "a series requires exactly one metric"],
        [{ series: "LABEL" }, "series", "series must differ from the label"],
        [{ series: "RAW" }, "series", "series requires a text, number, date or bool column"],
        [{ series: "ABSENT" }, "series", "unknown chart series column 'ABSENT'"],
        [{ series: "SERIES", values: [{ id: "ir1", col: "N" }] }, "values[0].fn", "each metric requires an aggregate function with multiple metrics or a series"],
        [{ values: [median, { id: "ir2", col: "N" }] }, "values[1].fn", "each metric requires an aggregate function with multiple metrics or a series"],
        [{ values: [median, { id: "ir2", col: "SERIES", fn: "min" }] }, "values[1].col", "chart values must be numeric"],
        [{ stack: "percent" }, "stack", "stack must be none or stacked"],
        [{ type: "line", stack: "stacked" }, "stack", "stack requires a bar or area chart"],
        [{ orientation: "diagonal" }, "orientation", "chart orientation must be"],
        [{ type: "area", orientation: "vertical" }, "orientation", "orientation requires a bar chart"],
        [{ hole: true }, "hole", "hole requires a pie chart"],
        [{ type: "pie", labelAxisTitle: "Labels" }, "labelAxisTitle", "a pie chart cannot have an axis title"],
        [{ type: "pie", valueAxisTitle: "Value" }, "valueAxisTitle", "a pie chart cannot have an axis title"],
        [{ series: "SERIES", sort: { by: "value" } }, "sort.by", "sorting by value requires one metric and no series"],
        [{ values: [median, count], sort: { by: "value" } }, "sort.by", "sorting by value requires one metric and no series"],
    ]) {
        const response = await server.handleRequest("/api/reports/facts/query", { method: "POST", body: JSON.stringify(state({ ...chart, ...fields })) });
        assert.equal(response.status, 400, path);
        assert.ok((await response.json()).details.startsWith("tables.points.composables[0]." + path + ": " + message), path);
    }
    const pie = await server.query("facts", state({ ...chart, type: "pie", hole: true }));
    assert.equal(pie.document.tables.points.composables[0].hole, true);
});

test("point and distinct series limits include the null series and stacks check all metric ids", async t => {
    const { server, db } = await chartData(t, { maxChartSeries: 2, maxChartPoints: 10 });
    assert.equal(server.getSchema("facts").limits.maxChartSeries, 2);
    for (const value of [0, 51, "12", 1.5, null]) assert.throws(() => server.registerReport({ name: "invalid",
        sql: "SELECT N FROM facts", maxChartSeries: value }), /maxChartSeries must be between 1 and 50/);
    const series = state({ ...chart, series: "SERIES" });
    await assert.rejects(server.query("facts", series), /\.series: chart would draw 3 series, more than the limit of 2/);
    server.registerReport({ name: "facts", sql: "SELECT * FROM facts", maxChartPoints: 3 });
    assert.equal(server.getSchema("facts").limits.maxChartSeries, 12);
    await assert.rejects(server.query("facts", series), /4 points \(label × series\), more than the limit of 3/);
    db.exec("UPDATE facts SET N = -100 WHERE LABEL = 'B'");
    const stacked = state({ ...chart, type: "area", stack: "stacked", values: [count, median] });
    await assert.rejects(server.query("facts", stacked), /values\[1\]: stacked charts require non-negative values/);
    stacked.tables.points.composables[0].stack = "none";
    assert.equal((await server.query("facts", stacked)).totalRows, 2);
});

test("numeric series preserve adjacent wide SQLite integers and count integer and real equivalents once", async t => {
    const { server } = await chartData(t);
    const definition = { name: "numeric", sql: "SELECT 'A' AS LABEL, 1 AS SERIES UNION ALL SELECT 'B', 1.0 UNION ALL SELECT 'C', 9007199254740992 UNION ALL SELECT 'D', 9007199254740993 UNION ALL SELECT 'E', NULL UNION ALL SELECT 'F', 1000000000000000128 UNION ALL SELECT 'G', 1000000000000000128.0" };
    server.registerReport({ ...definition, maxChartSeries: 5 });
    const document = state({ ...chart, series: "SERIES", values: [count] });
    const result = await server.query("numeric", document);
    assert.deepEqual(result.rows.map(r => r.SERIES), [1, 1, "9007199254740992", "9007199254740993", null, "1000000000000000128", "1000000000000000128"]);
    server.registerReport({ ...definition, maxChartSeries: 4 });
    await assert.rejects(server.query("numeric", document), /chart would draw 5 series/);
});

test("category chart measures and downloads keep the last digit of a wide SQLite integer", async t => {
    const { server } = await chartData(t);
    server.registerReport({ name: "numeric", sql: "SELECT 'A' AS LABEL, 9007199254740993 AS V" });
    const doc = state({ kind: "chart", type: "bar", label: "LABEL", values: [{ id: "ir1", col: "V", fn: "max" }] });
    assert.deepEqual((await server.query("numeric", doc)).rows, [{ LABEL: "A", ir1: "9007199254740993" }]);
    assert.match((await server.createCsvExport("numeric", doc)).content, /A,9007199254740993/);
    assert.match(await server.createHtmlExport("numeric", doc), />9007199254740993<\/td>/);
});

test("query and download refresh uncached chart schemas and validate the chart bindings", async t => {
    const { server } = await chartData(t);
    const dormant = { from: "grid", composables: [{ ...chart, series: "UNKNOWN" }] };
    const doc = { activeTable: "grid", tables: { grid: { from: "definition" }, dormant } };
    for (const run of [() => server.query("facts", doc), () => server.createCsvExport("facts", doc)])
        await assert.rejects(run(), /tables\.dormant\.composables\[0\]\.series: unknown chart series column/);
    dormant.composables[0].series = "SERIES";
    const result = await server.query("facts", doc);
    assert.deepEqual(result.document.tables.dormant.schema.map(column => column.name), ["LABEL", "SERIES", "ir1"]);
    assert.equal(dormant.schema, undefined);
    dormant.schema = result.document.tables.dormant.schema;
    dormant.composables[0].series = "UNKNOWN";
    assert.equal((await server.query("facts", doc)).totalRows, result.totalRows);
});

test("save and update bind uncached chart series and defer cached dormant column names", async t => {
    const { server } = await chartData(t);
    const grid = { from: "definition" };
    const request = (path, method, body) => server.handleRequest("/api/reports/" + path, { method, body: JSON.stringify(body) });
    const saved = await (await request("facts/saved", "POST", { title: "Original", state: { activeTable: "grid", tables: { grid } } })).json();
    const original = structuredClone(server.savedReports.reports.get(saved.id));
    const dormant = { from: "definition", composables: [{ ...chart, series: "UNKNOWN" }] };
    const document = { activeTable: "grid", tables: { grid, dormant } };
    for (const [schema, series, expected] of [[null, "UNKNOWN", "unknown chart series column"], [[], 42, "series must be a column name"]]) {
        dormant.schema = schema;
        dormant.composables[0].series = series;
        for (const res of [
            await request("facts/saved", "POST", { title: "Invalid", state: document }),
            await request(String(saved.id), "PUT", { title: "Changed", isDefault: true, state: document }),
        ]) {
            assert.equal(res.status, 400);
            assert.ok((await res.json()).details.includes("tables.dormant.composables[0].series: " + expected));
        }
        assert.deepEqual([...server.savedReports.reports.values()], [original]);
        assert.equal(server.savedReports.defaultReportIds.size, 0);
    }
    dormant.schema = [];
    dormant.composables[0].series = "UNKNOWN";
    assert.equal((await request("facts/saved", "POST", { title: "Deferred", state: document })).status, 201);
});
