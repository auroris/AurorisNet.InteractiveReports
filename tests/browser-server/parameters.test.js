import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDb, discoverSchema, executeLov, executeReport, InteractiveReportServer } from "../../src/browser-server/index.js";

const text = { type: "text", label: "Region" };
const number = { type: "number", label: "Amount" };
const date = { type: "date", label: "On" };
const period = { type: "period", label: "Period" };
const state = { activeTable: "base", tables: { base: { from: "definition", composables: [] } } };
async function setup(t) {
    const db = await createSqliteDb();
    t.after(() => db.close());
    return { server: new InteractiveReportServer(db), db };
}
const request = (server, path, body, method = "POST") => server.handleRequest("/api/" + path, {
    method, body: typeof body === "string" ? body : JSON.stringify(body),
});

test("registration rejects invalid declarations, expanded name collisions and invalid configured defaults", async t => {
    const { server } = await setup(t);
    const invalid = (parameters, path, extra = {}) => assert.throws(() =>
        server.registerReport({ name: "bad", sql: "SELECT 1", parameters, ...extra }), e => e.message.startsWith("Report 'bad': " + path + ":"));
    invalid({ "a-b": text }, "parameters.a-b");
    invalid({ ["x".repeat(31)]: text }, "parameters." + "x".repeat(31));
    invalid(Object.fromEntries(Array.from({ length: 21 }, (_, i) => ["p" + i, text])), "parameters");
    invalid({ Period: period, periodend: text }, "parameters.periodend");
    invalid({ a: text, A: text }, "parameters.A");
    invalid({ asOF: text }, "parameters.asOF");
    invalid({ period, periodStartSeconds: text }, "parameters.periodStartSeconds");
    invalid({ period, PERIODENDSECONDS: text }, "parameters.PERIODENDSECONDS");
    invalid({ asOfSeconds: text }, "parameters.asOfSeconds");
    invalid({ p: text }, "parameters.asOfSeconds", { contextParams: { ASOFSECONDS: {} } });
    invalid({ region: text }, "parameters.region", { contextParams: { ReGiOn: {} } });
    invalid({ p: period }, "parameters.p", { contextParams: { pFrom: {} } });
    invalid({ a: null }, "parameters.a");
    for (const [spec, path] of [
        [{ ...text, label: "  " }, "label"], [{ ...text, label: "x".repeat(101) }, "label"],
        [{ ...text, type: "list" }, "type"], [{ ...text, required: 1 }, "required"],
        [{ ...text, default: 3 }, "default"], [{ ...number, default: "4" }, "default"],
        [{ ...date, default: "2025-02-29" }, "default"], [{ ...period, default: "lastYear" }, "default"],
        [{ ...number, choices: [] }, "choices"], [{ ...text, choices: [] }, "choices"],
        [{ ...text, choices: Array(201).fill({ value: "x", label: "X" }) }, "choices"],
        [{ ...text, choices: [{ value: "", label: "A" }] }, "choices[0].value"],
        [{ ...text, choices: [{ value: "a".repeat(201), label: "A" }] }, "choices[0].value"],
        [{ ...text, choices: [{ value: "A", label: "  " }] }, "choices[0].label"],
        [{ ...text, choices: [{ value: "a", label: "1" }, { value: "a", label: "2" }] }, "choices[1].value"],
        [{ ...text, choices: [{ value: "A", label: "A" }], default: "B" }, "default"],
    ]) invalid({ p: spec }, "parameters.p." + path);
    for (const field of ["default", "choices", "required"]) invalid({ p: { ...text, [field]: null } }, "parameters.p." + field);
    invalid(null, "parameters");
    invalid({}, "timeZone", { timeZone: null });
    invalid({}, "timeZone", { timeZone: "Not/AZone" });
    invalid({ p: text }, "parameters.other", { defaultState: { parameters: { other: "x" } } });
    invalid({ p: text }, "asOf", { defaultState: { asOf: "yesterday" } });
});

test("schema defaults use today in the report zone for direct and HTTP calls, including cached schemas", async t => {
    const { server, db } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2024-03-01T06:59:00Z") });
    const def = { name: "r", sql: "SELECT @today AS Day, @required AS Missing", timeZone: "America/Edmonton",
        parameters: { today: { ...date, default: "today" }, required: { ...number, required: true },
            thisMonth: { ...period, default: "thisMonth" }, lastMonth: { ...period, default: "lastMonth" },
            lastQuarter: { ...period, default: "lastQuarter" }, region: { ...text, choices: [{ value: "A", label: "Alberta" }] } } };
    server.registerReport(def);
    const direct = discoverSchema(db, def);
    assert.equal(direct.today, "2024-02-29");
    assert.equal(direct.columns[0].type, "date");
    assert.deepEqual(direct.parameters.map(p => p.name), Object.keys(def.parameters));
    assert.equal(direct.parameters[1].default, null);
    assert.equal(direct.parameters[1].required, true);
    assert.deepEqual(direct.parameters[2].default, { from: "2024-02-01", to: "2024-02-29" });
    assert.deepEqual(direct.parameters[4].default, { from: "2023-10-01", to: "2023-12-31" });
    assert.deepEqual(server.getSchema("r").parameters, direct.parameters);
    t.mock.timers.setTime(Date.parse("2024-03-01T07:00:00Z"));
    const http = await (await server.handleRequest("/api/reports/r/schema")).json();
    assert.equal(http.timeZone, "America/Edmonton");
    assert.equal(http.today, "2024-03-01");
    assert.equal(server.getSchema("r").parameters[0].default, "2024-03-01");
    assert.deepEqual(http.parameters[3].default, { from: "2024-02-01", to: "2024-02-29" });
    const executed = await executeReport(db, def, { parameters: { required: 1 } }, direct);
    assert.equal(executed.document.parameters.today, "2024-03-01");
    assert.equal(executed.document.asOf, "2024-03-01T07:00:00.000Z");
    const lov = await executeLov(db, def, { document: { ...state, parameters: { required: 1 } }, table: "base", column: "Day" }, direct);
    assert.deepEqual(lov.items, ["2024-03-01"]);
    server.registerReport({ name: "none", sql: "SELECT 1 AS X" });
    assert.deepEqual(server.getSchema("none").parameters, []);
    assert.equal(server.getSchema("none").timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal((await server.query("none", {})).document.asOf, undefined);
    assert.equal((await server.query("none", { asOf: "2099-01-01T00:00:00Z" })).document.asOf, "2024-03-01T07:00:00.000Z");
    assert.equal((await request(server, "reports/none/query", { asOf: "tomorrow" })).status, 400);
});

test("document validation returns field-specific errors and explicitly cleared optional values stay null", async t => {
    const { server } = await setup(t);
    server.registerReport({ name: "r", sql: "SELECT @Region AS V", parameters: { Region: { ...text, default: "A",
        choices: [{ value: "A", label: "A" }] }, amount: number, day: date, period, needed: { ...text, required: true } } });
    for (const [parameters, path] of [
        [[], "parameters"], [{}, "parameters.needed"], [{ needed: null }, "parameters.needed"], [{ needed: "  " }, "parameters.needed"],
        [{ unknown: "x" }, "parameters.unknown"], [{ Region: "A", region: null }, "parameters.region"],
        [{ region: 3 }, "parameters.Region"], [{ region: "a" }, "parameters.Region"], [{ region: "z".repeat(201) }, "parameters.Region"],
        [{ amount: "4" }, "parameters.amount"], [{ amount: 1e35 }, "parameters.amount"],
        [{ day: "0000-01-01" }, "parameters.day"], [{ day: "2100-02-29" }, "parameters.day"],
        [{ period: [] }, "parameters.period"], [{ period: { from: "2020-01-01" } }, "parameters.period.to"],
        [{ period: { to: "2020-01-01" } }, "parameters.period.from"], [{ period: { extra: 3 } }, "parameters.period.extra"],
        [{ period: { from: "2020-01-01", to: "2019-12-31" } }, "parameters.period.to"],
        [{ period: { from: "bad", to: "2020-01-01" } }, "parameters.period.from"],
    ]) {
        const result = await request(server, "reports/r/query", { parameters });
        assert.equal(result.status, 400, path);
        assert.ok((await result.json()).validation[path]?.length, path);
    }
    for (const asOf of ["2020-02-30T12:00:00Z", "2020-02-01T24:00:00Z", "2024-01-01", "2020-01-01T00:00:00-07:00", 3]) {
        const r = await request(server, "reports/r/query", { asOf, parameters: { needed: "x" } });
        assert.ok((await r.json()).validation.asOf.length);
    }
    const errors = await (await request(server, "reports/r/query", { asOf: "bad", parameters: { amount: "bad", period: { from: "bad", to: 0 } } })).json();
    assert.deepEqual(Object.keys(errors.validation), ["asOf", "parameters.amount", "parameters.period.from", "parameters.period.to", "parameters.needed"]);
    const { document, rows } = await server.query("r", { parameters: { reGIon: null, needed: " x ", period: { from: null, to: null }, day: "0001-01-01" } });
    assert.deepEqual(document.parameters, { Region: null, amount: null, day: "0001-01-01", period: null, needed: "x" });
    assert.deepEqual(rows, [{ V: null }]);
});

test("period SQL binds use zoned midnight, DST gap advancement and a capped exclusive ending", async t => {
    const { server } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-10T15:04:05.123Z") });
    const bounds = async (timeZone, from, to, asOf) => {
        server.registerReport({ name: "r", timeZone, sql: "SELECT @pFrom AS F, @pTo AS T, @pStart AS A, @pEnd AS B, @asOf AS Cutoff",
            parameters: { p: period } });
        return server.query("r", { parameters: { p: { from, to } }, asOf });
    };
    let result = await bounds("America/Edmonton", "2024-11-03", "2024-11-03", "2027-01-01T00:00:00Z");
    assert.deepEqual(result.rows[0], { F: "2024-11-03", T: "2024-11-03", A: "2024-11-03 06:00:00", B: "2024-11-04 07:00:00", Cutoff: "2026-12-10 15:04:05.123" });
    assert.equal(result.document.asOf, "2026-12-10T15:04:05.123Z");
    result = await bounds("America/Santiago", "2019-09-08", "2019-09-08", "2019-09-08T12:14:33.1234567Z");
    assert.equal(result.rows[0].A, "2019-09-08 04:00:00");
    assert.equal(result.rows[0].B, "2019-09-08 12:14:33.1234567");
    assert.equal(result.document.asOf, "2019-09-08T12:14:33.1234567Z");
    result = await bounds("Etc/GMT-5", "0001-01-01", "9999-12-31", "2020-06-30T01:00:00Z");
    assert.equal(result.rows[0].A, "0001-01-01 00:00:00");
    assert.equal(result.rows[0].B, "2020-06-30 01:00:00");
});

test("period bounds and the cutoff bind as INTEGER seconds, NULL without a period and capped like periodEnd", async t => {
    const { server } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2025-01-01T03:00:00Z") });
    server.registerReport({ name: "r", timeZone: "America/Edmonton", parameters: { period }, sql: `SELECT @periodStartSeconds AS S,
        @periodEndSeconds AS E, @asOfSeconds AS A, typeof(@asOfSeconds) AS storage, (@periodEndSeconds - @periodStartSeconds) / 3600 AS hours,
        @periodEnd AS periodEnd` });
    const seconds = async (value, asOf) => (await server.query("r", { parameters: { period: value }, asOf })).rows[0];
    assert.deepEqual(await seconds({ from: "2024-11-03", to: "2024-11-03" }, "2024-11-05T00:00:00Z"),
        { S: 1730613600, E: 1730703600, A: 1730764800, storage: "integer", hours: 25, periodEnd: "2024-11-04 07:00:00" });
    assert.deepEqual(await seconds(null), { S: null, E: null, A: 1735700400, storage: "integer", hours: null, periodEnd: null });
    assert.deepEqual(await seconds({ from: "2024-11-03", to: "2024-11-04" }, "2024-11-04T06:59:59.999Z"),
        { S: 1730613600, E: 1730703599, A: 1730703599, storage: "integer", hours: 24, periodEnd: "2024-11-04 06:59:59.999" });
});

test("nested compilation binds repeated and mixed-case tokens without treating literals, comments or quoted names as inputs", async t => {
    const { server, db } = await setup(t);
    db.exec("CREATE TABLE orders (id INTEGER, region TEXT); INSERT INTO orders VALUES (1,'N'),(2,'S'),(3,'N');");
    const sql = `SELECT @tenant AS tenant, id AS ID, region AS REGION, '@region' AS "@limit", '@x''@region' AS [@unused], :constructor AS token, @toString AS token2
        FROM orders WHERE (@region IS NULL OR region = :REGION) AND id > @limit AND (@region IS NULL OR region = @region)
        /* @limit, @region */ -- @region\n`;
    server.registerReport({ name: "r", sql, contextParams: { tenant: {} }, parameters: { region: text, limit: { ...number, default: 0 }, constructor: text, toString: text } });
    const doc = { activeTable: "derived", tables: {
        base: { from: "definition", composables: [{ kind: "compute", computed: [{ id: "ir1", expr: "ID + 10" }] }] },
        derived: { from: "base", composables: [{ kind: "filter", filters: [{ expr: "ir1 > 11" }] }] },
    }, parameters: { region: "N", constructor: "kept", toString: "second" } };
    const result = await server.query("r", doc);
    assert.deepEqual(result.rows, [{ tenant: null, ID: 3, REGION: "N", "@limit": "@region", "@unused": "@x'@region", token: "kept", token2: "second", ir1: 13 }]);
    const lov = await server.lov("r", { document: doc, table: "derived", column: "REGION" });
    assert.deepEqual(lov.items, ["N"]);
    assert.match((await server.createCsvExport("r", doc)).content, /kept,second,13/);
    assert.match(await server.createHtmlExport("r", doc), />kept<\/td>/);
    server.registerReport({ name: "unaliased", sql: "SELECT @region, :REGION", parameters: { region: text } });
    assert.deepEqual((await server.query("unaliased", { parameters: { region: "N" } })).rows, [{ "@region": "N", ":REGION": "N" }]);
    const noMatch = await server.query("r", { parameters: { region: "North's warehouse" } });
    assert.equal(noMatch.rows.length, 0);
});

test("stored SQLite UTC timestamps obey a zoned inclusive start and exclusive cutoff across downloads", async t => {
    const { server, db } = await setup(t);
    db.exec(`CREATE TABLE events (id INTEGER, stamp DATETIME);
        INSERT INTO events VALUES (1,'2024-11-03 05:59:59.999'), (2,'2024-11-03 06:00:00'),
        (3,'2024-11-04 06:59:59.999'), (4,'2024-11-04 07:00:00');`);
    server.registerReport({ name: "events", timeZone: "America/Edmonton", parameters: { p: period }, sql:
        "SELECT id AS ID FROM events WHERE stamp >= @pStart AND stamp < @pEnd ORDER BY id" });
    const document = { parameters: { p: { from: "2024-11-03", to: "2024-11-03" } }, asOf: "2024-11-05T00:00:00Z" };
    assert.deepEqual((await server.query("events", document)).rows, [{ ID: 2 }, { ID: 3 }]);
    assert.deepEqual((await server.query("events", { ...document, asOf: "2024-11-04T06:59:59.999Z" })).rows, [{ ID: 2 }]);
    const csv = await request(server, "download/events/csv", document);
    assert.equal(csv.status, 200);
    assert.deepEqual((await csv.text()).trim().split(/\r?\n/), ["Id", "2", "3"]);
});

test("a pivot binds each metric condition before a parameterized source and its nested filter", async t => {
    const { server, db } = await setup(t);
    db.exec("CREATE TABLE sales (grp TEXT, kind TEXT, amt INTEGER, n INTEGER); INSERT INTO sales VALUES ('A','X',3,8),('A','Y',6,2),('A','Z',1,9),('B','Y',17,6)");
    server.registerReport({ name: "r", sql: "SELECT * FROM sales WHERE grp = @p0", parameters: { p0: text } });
    const doc = { activeTable: "pivot", parameters: { p0: "A" }, tables: {
        source: { from: "definition", composables: [{ kind: "filter", filters: [{ expr: "amt > 2" }] }] },
        pivot: { from: "source", composables: [{ kind: "pivot", rows: ["grp"], cols: ["kind"],
            values: [{ id: "tot", col: "amt", fn: "max" }, { id: "num", col: "n", fn: "max" }] }] },
    } };
    assert.deepEqual((await server.query("r", doc)).rows, [{ grp: "A", p_0_tot: 3, p_1_num: 8, p_2_tot: 6, p_3_num: 2 }]);
});

test("saved and seeded reports persist resolved choices and reopen with a fresh cutoff", async t => {
    const { server } = await setup(t);
    t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-06-01T07:00:00Z") });
    const def = { name: "r", sql: "SELECT @pFrom AS F, @region AS R", timeZone: "UTC",
        parameters: { p: { ...period, default: "lastMonth" }, region: { ...text, default: "N" } } };
    server.registerReport(def);
    const saved = await (await request(server, "reports/r/saved", { title: "Choice", state: { ...state, parameters: { region: "S" }, asOf: "2020-01-01T00:00:00Z" } })).json();
    const stored = () => server.savedReports.load("r", saved.id).state;
    assert.deepEqual(stored().parameters, { p: { from: "2026-05-01", to: "2026-05-31" }, region: "S" });
    assert.equal(stored().asOf, undefined);
    server.savedReports.ensureDefault("r", { ...state, parameters: { region: "N" }, asOf: "2020-01-01T00:00:00Z" });
    t.mock.timers.setTime(Date.parse("2026-07-01T08:00:00Z"));
    const refreshed = await server.loadDocument("r", saved.id);
    assert.equal(refreshed.result.document.asOf, "2026-07-01T08:00:00.000Z");
    assert.deepEqual(refreshed.result.rows, [{ F: "2026-05-01", R: "S" }]);
    assert.deepEqual((await server.loadDocument("r")).result.rows, [{ F: "2026-05-01", R: "N" }]);
    const updated = await request(server, "reports/" + saved.id, { state: { ...state, parameters: { region: null }, asOf: refreshed.result.document.asOf } }, "PUT");
    assert.equal(updated.status, 200);
    assert.equal(stored().parameters.region, null);
    assert.equal(stored().asOf, undefined);
    for (const [route, body, method] of [["reports/r/saved", { title: "Bad", state: { parameters: { extra: 1 } } }, "POST"],
        ["reports/" + saved.id, { state: { parameters: { extra: 1 } } }, "PUT"],
        ["download/r/csv", { parameters: { extra: 1 } }, "POST"], ["download/r/html", { parameters: { extra: 1 } }, "POST"],
        ["reports/r/lov", { document: { ...state, parameters: { extra: 1 } }, table: "base", column: "R" }, "POST"]]) {
        const r = await request(server, route, body, method);
        assert.equal(r.status, 400);
        assert.deepEqual((await r.json()).validation["parameters.extra"], ["unknown report parameter"]);
    }
});

test("submitted parameter dictionaries replace configured document choices and then take declaration defaults", async t => {
    const { server } = await setup(t);
    server.registerReport({ name: "r", sql: "SELECT @a AS A, @b AS B", parameters: { a: { ...text, default: "spec" }, b: text },
        defaultState: { ...state, parameters: { a: "document", b: "B" } } });
    assert.deepEqual((await server.loadDocument("r")).result.rows, [{ A: "document", B: "B" }]);
    const explicit = { ...state, parameters: { b: null } };
    assert.deepEqual((await server.query("r", explicit)).rows, [{ A: "spec", B: null }]);
    const saved = server.savedReports.save("r", { title: "Without state", state });
    assert.deepEqual((await server.loadDocument("r", saved.id)).result.rows, [{ A: "document", B: "B" }]);
    const cleared = server.savedReports.save("r", { title: "Cleared", state: explicit });
    assert.deepEqual((await server.loadDocument("r", cleared.id)).result.rows, [{ A: "spec", B: null }]);
});

test("HTTP decimal inputs retain the exact positive and negative decimal boundaries through save and load", async t => {
    const { server } = await setup(t);
    server.registerReport({ name: "r", sql: "SELECT @n AS V", parameters: { n: number } });
    server.registerReport({ name: "sqlnumber", sql: "SELECT typeof(@n) AS storage, @n < 1 AS smaller", parameters: { n: number } });
    const fraction = await request(server, "reports/sqlnumber/query", '{"parameters":{"n":0.10000000000000001}}');
    const json = await fraction.text();
    assert.deepEqual(JSON.parse(json).rows, [{ storage: "real", smaller: 1 }]);
    assert.match(json, /"parameters":\{"n":0\.10000000000000001\}/);
    const max = "79228162514264337593543950335";
    for (const value of [max, "-" + max]) {
        const body = '{"title":"number ' + value + '","state":{"parameters":{"n":' + value + '}}}';
        const res = await request(server, "reports/r/saved", body);
        assert.equal(res.status, 201);
        const saved = await res.json();
        const hydrated = await server.handleRequest("/api/reports/r/" + saved.id);
        assert.match(await hydrated.text(), new RegExp('"parameters":\\{"n":' + value + '\\}'));
    }
    for (const value of [max + ".01", "-" + max + ".01", "79228162514264337593543950336", "-79228162514264337593543950336", "1e1000"]) {
        const res = await request(server, "reports/r/query", '{"parameters":{"n":' + value + '}}');
        assert.equal(res.status, 400);
        assert.deepEqual((await res.json()).validation["parameters.n"], ["number must be a JSON number in the decimal range"]);
    }
});

test("integral decimal parameters match the exact stored SQLite integer in queries and downloads", async t => {
    const { server, db } = await setup(t);
    db.exec(`CREATE TABLE entries (id INTEGER PRIMARY KEY);
        INSERT INTO entries VALUES (9007199254740992), (9007199254740993), (9223372036854775807), (-9223372036854775808)`);
    server.registerReport({ name: "r", sql: "SELECT id, typeof(@n) AS storage FROM entries WHERE id = @n", parameters: { n: number } });
    for (const [wire, id] of [["9007199254740993", "9007199254740993"], ["9.007199254740993e15", "9007199254740993"],
        ["9007199254740993.00000000000001", "9007199254740993"],
        ["9223372036854775807.0", "9223372036854775807"], ["-9223372036854775808", "-9223372036854775808"]]) {
        const body = '{"parameters":{"n":' + wire + '}}';
        const response = await request(server, "reports/r/query", body);
        assert.deepEqual((await response.json()).rows, [{ id, storage: "integer" }]);
        const csv = await request(server, "download/r/csv", body);
        assert.match(await csv.text(), new RegExp(id + ",integer"));
    }
});

test("decimal SQL binds round to even at the final supported digit and retain the submitted parameter", async t => {
    const { server } = await setup(t);
    server.registerReport({ name: "r", sql: "SELECT typeof(@n) AS storage, @n AS bound", parameters: { n: number } });
    for (const [wire, storage, bound] of [["1e-300", "integer", 0], ["2.5e-28", "real", 2e-28], ["3.5e-28", "real", 4e-28]]) {
        const response = await request(server, "reports/r/query", '{"parameters":{"n":' + wire + '}}');
        const result = await response.json();
        assert.deepEqual(result.rows, [{ storage, bound }]);
        assert.equal(result.document.parameters.n, Number(wire));
    }
});

test("decimal binds retain REAL division, authored column names and exact parameter digits", async t => {
    const { server, db } = await setup(t);
    db.exec("CREATE TABLE ir_bound (divisor INTEGER); INSERT INTO ir_bound VALUES (2)");
    const sql = `SELECT @n, typeof(@n), @n / divisor, q.v AS "quoted""alias", :other AS extra
        FROM ir_bound CROSS JOIN (SELECT :N AS v) AS q`;
    server.registerReport({ name: "r", sql, parameters: { n: number, other: text } });
    const columns = ["@n", "typeof(@n)", "@n / divisor", 'quoted"alias', "extra"];
    assert.deepEqual(server.getSchema("r").columns.map(c => c.name), columns);
    for (const [wire, kind, value, quotient] of [
        ["1.00000000000000001", "real", 1, 0.5], ["-1.00000000000000001", "real", -1, -0.5],
        ["1", "integer", 1, 0], ["1.25", "real", 1.25, 0.625],
    ]) {
        const body = '{"parameters":{"n":' + wire + ',"other":"retained"}}';
        const response = await request(server, "reports/r/query", body);
        const result = await response.text();
        assert.equal(response.status, 200, result);
        assert.ok(result.includes('"parameters":{"n":' + wire + ','));
        assert.deepEqual(JSON.parse(result).rows, [{
            "@n": value, "typeof(@n)": kind, "@n / divisor": quotient, 'quoted"alias': value, extra: "retained",
        }]);
        const csv = await request(server, "download/r/csv", body);
        assert.ok((await csv.text()).includes([value, kind, quotient, value, "retained"].join(",")));
    }
});

test("decimal casts preserve nested parameter columns and quoted generated expression names", async t => {
    const { server } = await setup(t);
    server.registerReport({ name: "nested", parameters: { n: number }, sql: `
        SELECT s."@n" / 2 AS bare, typeof(s."@n") AS storage, s.ratio AS aliased, s.[@n / 2] AS generated,
            s.[@n / "d"] AS quoted
        FROM (SELECT DISTINCT 0 AS first, /* bare parameter */ @n, @n / 2 AS ratio, @n / 2, @n / "d"
            FROM (SELECT 2 AS d)) AS s` });
    const response = await request(server, "reports/nested/query", '{"parameters":{"n":1.00000000000000001}}');
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.deepEqual(result.rows, [{ bare: 0.5, storage: "real", aliased: 0.5, generated: 0.5, quoted: 0.5 }]);
});

test("required parameters returning no sample rows preserve aliased column types for charts and calendars", async t => {
    const { server, db } = await setup(t);
    db.exec(`CREATE TABLE tickets (owner TEXT, effort INTEGER, opened DATE, done BOOLEAN);
        INSERT INTO tickets VALUES ('A', 7, '2026-02-10', 1)`);
    server.registerReport({ name: "tickets", parameters: { who: { ...text, required: true } },
        sql: `SELECT effort AS n, opened AS d, done AS b, '@who' AS "@who" FROM tickets WHERE owner = :WHO /* @who */` });
    const schema = server.getSchema("tickets");
    assert.deepEqual(schema.columns.map(c => [c.name, c.type]), [["n", "number"], ["d", "date"], ["b", "bool"], ["@who", "text"]]);
    assert.equal(db.queryScalar("SELECT count(*) FROM sqlite_temp_schema"), 0);
    const doc = { parameters: { who: "A" }, activeTable: "v", tables: { v: { from: "definition", composables: [
        { kind: "chart", type: "kpi", values: [{ id: "ir1", col: "n", fn: "sum" }] },
    ] } } };
    assert.deepEqual((await server.query("tickets", doc)).rows, [{ ir1: 7 }]);
    doc.tables.v.composables = [{ kind: "calendar", start: "d", title: "n", category: "b" }];
    assert.deepEqual((await server.query("tickets", doc)).rows, [{ d: "2026-02-10", n: 7, b: 1 }]);
});

test("HTTP decimal wire values and ordinary JSON strings round-trip on runtimes without JSON.rawJSON", async t => {
    const { server } = await setup(t);
    const native = JSON.rawJSON;
    JSON.rawJSON = undefined;
    try {
        server.registerReport({ name: "r", sql: "SELECT typeof(@n) AS storage", parameters: { n: number, note: text } });
        const n = "79228162514264337593543950335";
        const note = '\0' + n + ' "\\u0000"';
        const params = '{"n":' + n + ',"note":' + JSON.stringify(note) + '}';
        const saved = await (await request(server, "reports/r/saved", '{"title":"Exact","state":{"parameters":' + params + '}}')).json();
        const result = await (await server.handleRequest("/api/reports/r/" + saved.id)).text();
        assert.ok(result.includes('"n":' + n));
        assert.equal(JSON.parse(result).result.document.parameters.note, note);
        assert.equal(JSON.parse(result).result.rows[0].storage, "real");
        const bad = await request(server, "reports/r/query", '{"parameters":{"n":' + n + '.1}}');
        assert.deepEqual((await bad.json()).validation["parameters.n"], ["number must be a JSON number in the decimal range"]);
    } finally {
        if (native) JSON.rawJSON = native;
        else delete JSON.rawJSON;
    }
});
