import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDb, InteractiveReportServer } from "../../src/browser-server/index.js";

/** Constructs date labels around Sundays, a quarter boundary and a year boundary. */
async function chartData(t) {
    const db = await createSqliteDb();
    t.after(() => db.close());
    db.exec(`CREATE TABLE facts (D DATE, N REAL);
        INSERT INTO facts VALUES ('2024-04-01', 31), ('2023-12-31', 2), ('2024-03-31', 21),
        ('2024-01-01', 4), ('2024-01-01', 8), ('2024-01-01', 60), ('2024-04-01', 33), ('2024-01-01', NULL)`);
    const server = new InteractiveReportServer(db);
    server.registerReport({ name: "facts", sql: "SELECT D, N FROM facts" });
    const chart = { kind: "chart", type: "bar", label: "d", values: [{ id: "ir91", col: "N", fn: "median" }], bucket: "week" };
    const state = { activeTable: "view", tables: {
        base: { from: "definition", composables: [{ kind: "labels", labels: { D: "Order date" } },
            { kind: "formats", formats: { D: { mask: "yyyy" } } }] },
        view: { from: "base", composables: [chart] },
    } };
    return { server, chart, state };
}

test("date buckets group by the displayed label for both week starts and exact odd and even medians", async t => {
    const { server, chart, state } = await chartData(t);
    for (const [bucket, weekStart, dates, medians] of [
        ["day", null, ["2023-12-31", "2024-01-01", "2024-03-31", "2024-04-01"], [2, 8, 21, 32]],
        ["week", null, ["2023-12-25", "2024-01-01", "2024-03-25", "2024-04-01"], [2, 8, 21, 32]],
        ["week", "sunday", ["2023-12-31", "2024-03-31"], [6, 31]],
        ["month", null, ["2023-12-01", "2024-01-01", "2024-03-01", "2024-04-01"], [2, 8, 21, 32]],
        ["quarter", null, ["2023-10-01", "2024-01-01", "2024-04-01"], [2, 14.5, 32]],
        ["year", null, ["2023-01-01", "2024-01-01"], [2, 26]],
    ]) {
        Object.assign(chart, { bucket, weekStart });
        const result = await server.query("facts", state);
        assert.deepEqual(result.rows.map(r => r.D), dates);
        assert.deepEqual(result.rows.map(r => r.ir91), medians);
        assert.deepEqual(result.columns.map(c => [c.name, c.type]), [["D", "date"], ["ir91", "number"]]);
        assert.equal(result.columns[0].label, "Order date");
        assert.equal(result.document.tables.view.composables[0].bucket, bucket);
    }
    Object.assign(chart.values[0], { col: "D", fn: "countDistinct" });
    chart.sort = { by: "value", dir: "desc" };
    const sorted = await server.query("facts", state);
    assert.deepEqual(sorted.rows.map(r => [r.D, r.ir91]), [["2024-01-01", 3], ["2023-01-01", 1]]);
    state.tables.view.composables.push({ kind: "sort", sorts: [{ col: "D", dir: "asc" }] });
    assert.deepEqual((await server.query("facts", state)).rows.map(r => r.D), ["2023-01-01", "2024-01-01"]);
    state.tables.view.composables.push({ kind: "formats", formats: { D: { mask: "yyyy-mm" } } });
    const csv = await server.handleRequest("/api/download/facts/csv", { method: "POST", body: JSON.stringify(state) });
    assert.equal(csv.status, 200);
    assert.match(await csv.text(), /2023-01,1\r?\n2024-01,3/);
});

test("a chart ancestor sorts computed dependencies and groups before filtering regardless of document order", async t => {
    const { server, chart, state } = await chartData(t);
    state.tables.base.composables = [{ kind: "compute", computed: [
        { id: "ir2", expr: "ir1 + 1" }, { id: "ir1", expr: "TO_DATE(D)" },
    ] }];
    const filter = { kind: "filter", filters: [{ expr: "ir2 = TO_DATE('2024-01-01')" }] };
    chart.label = "ir2";
    chart.values[0].fn = "sum";
    state.activeTable = "child";
    state.tables.child = { from: "view", composables: [] };
    for (const operations of [[filter, chart], [chart, filter]]) {
        state.tables.view.composables = operations;
        assert.deepEqual((await server.query("facts", state)).rows, [{ ir2: "2024-01-01", ir91: 74 }]);
    }
});

test("invalid chart bucket settings identify the authored field at the query endpoint", async t => {
    const { server, chart, state } = await chartData(t);
    for (const [changes, field, reason] of [
        [{ bucket: "fortnight" }, "bucket", "bucket must be day, week, month, quarter or year"],
        [{ bucket: "day", label: "N" }, "bucket", "bucket requires a date label"],
        [{ bucket: null, weekStart: "sunday" }, "weekStart", "weekStart requires a week bucket"],
        [{ bucket: "week", weekStart: "tuesday" }, "weekStart", "weekStart must be monday or sunday"],
        [{ kind: "group" }, "bucket", "bucket requires a chart"],
    ]) {
        state.tables.view.composables = [{ ...chart, ...changes }];
        const response = await server.handleRequest("/api/reports/facts/query", { method: "POST", body: JSON.stringify(state) });
        assert.equal(response.status, 400);
        assert.equal((await response.json()).details, `tables.view.composables[0].${field}: ${reason}`);
    }
    state.activeTable = "base";
    for (const [field, value, reason] of [["bucket", "week", "bucket requires a chart"], ["weekStart", "sunday", "weekStart requires a week bucket"]]) {
        state.tables.view.composables = [{ kind: "group", [field]: value }];
        const response = await server.handleRequest("/api/reports/facts/query", { method: "POST", body: JSON.stringify(state) });
        assert.equal(response.status, 400);
        assert.equal((await response.json()).details, `tables.view.composables[0].${field}: ${reason}`);
    }
});

test("chart and table sorts bind directions, null ordering and output columns", async t => {
    const { server, chart, state } = await chartData(t);
    const request = () => server.handleRequest("/api/reports/facts/query", { method: "POST", body: JSON.stringify(state) });
    for (const [composables, path] of [
        [[{ ...chart, sort: { by: "label", dir: "later" } }], "[0].sort.dir"],
        [[{ ...chart, sort: { by: "rank" } }], "[0].sort.by"],
        [[chart, { kind: "sort", sorts: [{ col: "D", dir: "later" }] }], "[1].sorts[0].dir"],
        [[chart, { kind: "sort", sorts: [{ col: "D", nulls: "center" }] }], "[1].sorts[0].nulls"],
    ]) {
        state.tables.view.composables = composables;
        const response = await request();
        assert.equal(response.status, 400);
        assert.ok((await response.json()).details.startsWith(`tables.view.composables${path}:`));
    }
    state.tables.view.composables = [chart, { kind: "sort", sorts: [{ col: "missing" }] }];
    const result = await server.query("facts", state);
    assert.deepEqual(result.ignored, [{ kind: "sort", detail: "unknown column 'missing'" }]);
    assert.equal(result.rows[0].D, "2023-12-25");
    state.tables.view.composables[1].sorts = [{ col: "d", dir: "Desc", nulls: "Last" }];
    assert.equal((await server.query("facts", state)).rows[0].D, "2024-04-01");
});
