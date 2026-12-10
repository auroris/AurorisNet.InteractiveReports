import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDb, InteractiveReportServer } from "../../src/browser-server/index.js";

async function pointData(t) {
    const db = await createSqliteDb();
    t.after(() => db.close());
    db.exec(`CREATE TABLE points (L TEXT, S TEXT, X INTEGER, Y REAL, Z REAL);
        INSERT INTO points VALUES ('A','j',-2,8,4),('A','j',-2,8,4),
            ('A','k',3,-5,0),('B',NULL,9007199254740993,6,NULL);`);
    const server = new InteractiveReportServer(db);
    server.registerReport({ name: "points", sql: "SELECT * FROM points" });
    return { db, server };
}
const coords = [{ id: "ir6", col: "X" }, { id: "ir2", col: "Y" }, { id: "ir9", col: "Z" }];
const sums = coords.map(m => ({ ...m, fn: "sum" }));
const state = (type, values, fields = {}, ...extra) => ({ activeTable: "view", tables: {
    view: { from: "definition", composables: [{ kind: "chart", type, values, ...fields }, ...extra] },
} });

test("raw points preserve repeated coordinates, null and zero sizes, series and exact wide integers", async t => {
    const { server } = await pointData(t);
    for (const type of ["scatter", "bubble"]) {
        const values = type === "scatter" ? coords.slice(0, 2) : coords;
        const doc = state(type, values, { series: "s", labelAxisTitle: "Distance", valueAxisTitle: "Elevation" },
            { kind: "labels", labels: { ir6: "East" } }, { kind: "formats", formats: { ir2: { mask: "0.00" } } },
            { kind: "sort", sorts: [{ col: "ir6", dir: "asc" }] });
        const r = await server.query("points", doc);
        assert.deepEqual(r.columns.map(c => c.name), ["S", ...values.map(m => m.id)]);
        assert.equal(r.totalRows, 4);
        assert.deepEqual(r.rows[0], r.rows[1]);
        assert.deepEqual(r.rows.map(row => [row.ir6, row.ir2]), [[-2, 8], [-2, 8], [3, -5], ["9007199254740993", 6]]);
        if (type === "bubble") assert.deepEqual(r.rows.map(row => row.ir9), [4, 4, 0, null]);
        assert.match((await server.createCsvExport("points", doc)).content, /9007199254740993,6\.00/);
        assert.match(await server.createHtmlExport("points", doc), />East<\/th>/);
        assert.match(await server.createHtmlExport("points", doc), />-5\.00<\/td>/);
    }
    assert.deepEqual((await server.query("points", state("scatter", coords.slice(0, 2)))).columns.map(c => c.name), ["ir6", "ir2"]);
});

test("grouped points aggregate each role by label and optional series, and export the selected order", async t => {
    const { server } = await pointData(t);
    const scatter = await server.query("points", state("scatter", sums.slice(0, 2), { label: "l" }));
    assert.deepEqual(scatter.rows[0], { L: "A", ir6: -1, ir2: 11 });
    const doc = state("bubble", [sums[0], { ...coords[1], fn: "median" }, sums[2]], { label: "l", series: "s" },
        { kind: "select", columns: ["ir9", "s", "ir2", "l", "ir6"] }, { kind: "labels", labels: { ir9: "Size" } });
    const result = await server.query("points", doc);
    assert.deepEqual(result.columns.map(c => c.name), ["ir9", "S", "ir2", "L", "ir6"]);
    assert.equal(result.totalRows, 3);
    assert.deepEqual(result.rows[0], { L: "A", S: "j", ir6: -4, ir2: 8, ir9: 8 });
    assert.match((await server.createCsvExport("points", doc)).content, /8,j,8,A,-4/);
    assert.match(await server.createHtmlExport("points", doc), />Size<\/th>/);
});

test("adjacent wide numeric point labels stay distinct in queries and exports", async t => {
    const { db, server } = await pointData(t);
    db.exec("INSERT INTO points VALUES ('C', NULL, 9007199254740992, 6, NULL)");
    for (const [type, values] of [["scatter", sums.slice(0, 2)], ["bubble", sums]]) {
        const doc = state(type, values, { label: "X" });
        const result = await server.query("points", doc);
        const labels = result.rows.map(row => row.X).filter(value => typeof value === "string");
        assert.deepEqual(labels.sort(), ["9007199254740992", "9007199254740993"]);
        const csv = (await server.createCsvExport("points", doc)).content;
        assert.match(csv, /^9007199254740992,/m);
        assert.match(csv, /^9007199254740993,/m);
    }
});

test("KPI has one aggregate row on populated, all-null and empty inputs, with stable exported headings and masks", async t => {
    const { db, server } = await pointData(t);
    const doc = state("kpi", [{ ...coords[0], fn: "max" }, { ...coords[2], fn: "median" }, { id: "ir8", fn: "count" }],
        {}, { kind: "labels", labels: { ir9: "Middle size" } }, { kind: "formats", formats: { ir9: { mask: "0.00" } } });
    const r = await server.query("points", doc);
    assert.deepEqual(r.rows, [{ ir6: "9007199254740993", ir9: 4, ir8: 4 }]);
    assert.match((await server.createCsvExport("points", doc)).content, /9007199254740993,4\.00,4/);
    assert.match(await server.createHtmlExport("points", doc), />Middle size<\/th>/);
    db.exec("UPDATE points SET Z=NULL");
    assert.equal((await server.query("points", doc)).rows[0].ir9, null);
    db.exec("DELETE FROM points");
    const empty = await server.query("points", doc);
    assert.equal(empty.totalRows, 1);
    assert.deepEqual(empty.rows, [{ ir6: null, ir9: null, ir8: 0 }]);
});

test("field, role, numeric and aggregation errors retain their authored paths", async t => {
    const { server } = await pointData(t);
    const cases = [
        [state("scatter", coords), "values"], [state("bubble", coords.slice(0, 2)), "values"],
        [state("kpi", []), "values"], [state("kpi", Array.from({ length: 9 }, (_, i) => ({ id: "ir"+(1+i), fn: "count" }))), "values"],
        [state("scatter", [coords[0], sums[1]]), "values[1].fn"], [state("bubble", sums), "values[0].fn"],
        [state("scatter", [sums[0], coords[1]], { label: "L" }), "values[1].fn"], [state("kpi", [coords[0]]), "values[0].fn"],
        [state("scatter", [coords[0], { ...coords[1], col: "L" }]), "values[1].col"],
        [state("bubble", [coords[0], coords[1], { ...coords[2], col: "MISSING" }]), "values[2].col"],
        [state("bubble", sums, { label: "L", series: "l" }), "series"], [state("scatter", sums.slice(0, 2), { label: "MISSING" }), "label"],
        [state("kpi", [sums[0]], { label: "L" }), "label"], [state("kpi", [sums[0]], { series: "S" }), "series"],
    ];
    for (const [type, values] of [["scatter", coords.slice(0, 2)], ["bubble", coords], ["kpi", [sums[0]]]]) {
        const fields = { sort: { by: "label" }, stack: "none", orientation: "vertical", hole: false, bucket: "week", weekStart: "monday" };
        if (type === "kpi") Object.assign(fields, { labelAxisTitle: "x", valueAxisTitle: "y" });
        for (const [field, value] of Object.entries(fields)) cases.push([state(type, values, { [field]: value }), field]);
    }
    for (const [doc, path] of cases) {
        const r = await server.handleRequest("/api/reports/points/query", { method: "POST", body: JSON.stringify(doc) });
        assert.equal(r.status, 400, path);
        const error = await r.json();
        const field = "tables.view.composables[0]." + path;
        assert.equal(error.validation[field].length, 1, path);
        assert.equal(error.details, field + ": " + error.validation[field][0]);
    }
});

test("query and saved report boundaries validate point roles and axis titles before binding", async t => {
    const { server } = await pointData(t);
    const request = (route, method, payload) => server.handleRequest("/api/reports/" + route, { method, body: JSON.stringify(payload) });
    const valid = state("scatter", coords.slice(0, 2));
    const created = await request("points/saved", "POST", { title: "Valid", state: valid });
    assert.equal(created.status, 201);
    const { id } = await created.json();
    const original = structuredClone(server.savedReports.reports.get(id));
    for (const [field, invalid] of [["label", 42], ["series", 42], ["type", 42], ["labelAxisTitle", {}], ["valueAxisTitle", []]]) {
        const doc = structuredClone(valid);
        doc.tables.view.composables[0][field] = invalid;
        for (const result of [await request("points/query", "POST", doc),
            await request("points/saved", "POST", { title: "Invalid", state: doc }),
            await request(String(id), "PUT", { title: "Invalid", isDefault: true, state: doc })]) {
            assert.equal(result.status, 400);
            assert.ok((await result.json()).details.includes("tables.view.composables[0]." + field + ":"));
        }
    }
    assert.deepEqual([...server.savedReports.reports.values()], [original]);
    assert.equal(server.savedReports.defaultReportIds.size, 0);
});

test("point caps count repeated rows, series caps count null and negative sizes fail after aggregation", async t => {
    const { server, db } = await pointData(t);
    server.registerReport({ name: "points", sql: "SELECT * FROM points", maxChartPoints: 3 });
    await assert.rejects(server.query("points", state("scatter", coords.slice(0, 2), { series: "S" })), /4 points, more than the limit of 3/);
    server.registerReport({ name: "points", sql: "SELECT * FROM points", maxChartSeries: 2 });
    await assert.rejects(server.query("points", state("bubble", coords, { series: "S" })), /3 series, more than the limit of 2/);
    db.exec("UPDATE points SET Z=-20 WHERE S='k'");
    for (const doc of [state("bubble", coords), state("bubble", sums, { label: "L" })]) {
        const result = await server.handleRequest("/api/reports/points/query", { method: "POST", body: JSON.stringify(doc) });
        assert.equal(result.status, 400);
        const error = await result.json();
        assert.equal(error.details, "tables.view.composables[0].values[2]: bubble sizes must not be negative");
        assert.deepEqual(error.validation, { "tables.view.composables[0].values[2]": ["bubble sizes must not be negative"] });
    }
});
