import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDb, InteractiveReportServer } from "../../src/browser-server/index.js";

/** Creates dated rows with overlapping intervals, filter values and an edit-link key. */
async function events() {
    const db = await createSqliteDb();
    db.exec(`CREATE TABLE events (id INTEGER, start_date DATE, end_date DATE, title TEXT, cat INTEGER, notes TEXT, data BLOB);
        INSERT INTO events VALUES
        (1, '2026-01-01', '2026-01-10', 'overlap', 0, 'match', X'00'),
        (2, '2026-01-10', '2026-01-09', 'short', 0, 'match', NULL),
        (3, '2026-01-10', NULL, 'absent end', 0, 'match', NULL),
        (4, '2026-01-11', '2026-01-11', 'outside', 0, 'match', NULL),
        (5, NULL, '2026-01-10', 'no start', 0, 'match', NULL),
        (6, '2026-01-01', '2026-01-10', 'filtered', 1, 'match', NULL),
        (7, '2026-01-01', '2026-01-10', 'unsearched', 0, 'other', NULL)`);
    const server = new InteractiveReportServer(db);
    const definition = { name: "events", sql: "SELECT * FROM events", maxCalendarEvents: 2,
        editLink: { urlTemplate: "/edit/{ID}" } };
    server.registerReport(definition);
    const calendar = { kind: "calendar", start: "start_date", end: "end_date", title: "title", category: "cat" };
    const state = { activeTable: "events", page: { index: 3, size: 1 }, search: "match",
        range: { from: "2026-01-10", to: "2026-01-11" },
        tables: { events: { from: "definition", composables: [calendar, { kind: "filter", filters: [{ expr: "cat = 0" }] }] } } };
    return { server, definition, calendar, state };
}

test("calendar POST filters the full relation and returns a capped ordered projection with edit-link data", async () => {
    const { server, definition, calendar, state } = await events();
    assert.equal(server.getSchema("events").limits.maxCalendarEvents, 2);
    assert.ok(server.getSchema("events").features.includes("calendar"));
    const response = await server.handleRequest("/api/reports/events/query", { method: "POST", body: JSON.stringify(state) });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.totalRows, 3);
    assert.deepEqual(result.columns.map(c => c.name), ["start_date", "end_date", "title", "cat"]);
    assert.deepEqual(Object.keys(result.rows[0]), ["start_date", "end_date", "title", "cat", "id"]);
    assert.deepEqual(result.rows.map(r => r.id), [1, 3]);
    assert.deepEqual(result.document.range, state.range);
    assert.deepEqual(result.page, { index: 1, size: 2 });

    delete calendar.end;
    const single = await server.query("events", state);
    assert.deepEqual(single.rows.map(r => r.id), [3, 2]);

    delete state.range;
    const all = await server.query("events", state);
    assert.equal(all.totalRows, 4);
    assert.equal(all.rows.length, 2);

    server.registerReport({ ...definition, maxCalendarEvents: undefined });
    assert.equal(server.getSchema("events").limits.maxCalendarEvents, 2000);
    for (const maxCalendarEvents of [0, 10001])
        assert.throws(() => {
            server.registerReport({ ...definition, maxCalendarEvents });
            server.getSchema("events");
        }, /maxCalendarEvents must be between 1 and 10000/);
});

test("calendar roles bind to computed columns before the calendar filters run", async () => {
    const { server, calendar, state } = await events();
    Object.assign(calendar, { start: "ir1", title: "ir2", category: "ir3", layout: "list", weekStart: "monday" });
    state.tables.events.composables.push(
        { kind: "filter", filters: [{ expr: "ir3 = 0" }] },
        { kind: "compute", computed: [
            { id: "ir1", expr: "TO_DATE(start_date)" },
            { id: "ir2", expr: "UPPER(title)" },
            { id: "ir3", expr: "cat" },
        ] });
    const result = await server.query("events", state);
    assert.deepEqual(result.columns.map(c => c.type), ["date", "date", "text", "number"]);
    assert.deepEqual(result.rows.map(r => r.ir2), ["OVERLAP", "ABSENT END"]);
});

test("forward references and date offsets produce the calendar range edges", async () => {
    const { server, calendar, state } = await events();
    state.search = null;
    calendar.start = "ir1";
    delete calendar.end;
    state.tables.source = { from: "definition", composables: [
        { kind: "compute", computed: [{ id: "ir2", expr: "ir3 - 1" }] },
        { kind: "compute", computed: [{ id: "ir3", expr: "TO_DATE(start_date) + 1" }] },
    ] };
    state.tables.events.from = "source";
    state.tables.events.composables.push(
        { kind: "compute", computed: [{ id: "ir1", expr: "ir4 + 1" }] },
        { kind: "compute", computed: [{ id: "ir4", expr: "ir2" }] });
    state.range = { from: "2026-01-11", to: "2026-01-12" };
    const result = await server.query("events", state);
    assert.deepEqual(result.rows.map(r => [r.id, r.ir1]), [
        [3, "2026-01-11 00:00:00"], [2, "2026-01-11 00:00:00"],
    ]);
    assert.equal(result.totalRows, 2);
});

test("calendar computations count disabled rules and every ancestor before parsing", async () => {
    const { server, state } = await events();
    const rules = count => Array.from({ length: count }, (_, i) => ({ id: `ir${i}`, expr: "1", enabled: false }));
    const ancestor = { kind: "compute", computed: rules(19) };
    state.tables.source = { from: "definition", composables: [ancestor] };
    state.tables.events.from = "source";
    const local = { kind: "compute", computed: [{ id: "ir20", expr: "1" }] };
    state.tables.events.composables.push(local);
    assert.equal((await server.query("events", state)).totalRows, 3);

    ancestor.computed[0] = { id: "ir0", expr: "(" };
    local.computed.push({ id: "ir21", expr: "1" });
    const message = "at most 20 computed columns per report state";
    await assert.rejects(server.query("events", state), { message: `tables.events.composables[2].computed: ${message}` });
    ancestor.computed = rules(21);
    await assert.rejects(server.query("events", state), { message: `tables.source.composables[0].computed: ${message}` });
});

test("calendar parse and emission diagnostics retain authored rule paths after ordering", async () => {
    const { server, state } = await events();
    const invalid = { id: "ir1", expr: "(" };
    state.tables.events.composables.push(
        { kind: "compute", computed: [{ id: "ir0", expr: "1", enabled: false }, invalid] },
        { kind: "compute", computed: [{ id: "ir2", expr: "TO_DATE(start_date)" }] });
    for (const [expr, reason] of [["(", "unexpected end of expression"],
        ["ir2 + ir2", "two dates cannot be added at position 5"],
        ["TO_DATE(Missing)", "unknown column 'Missing' at this transformation stage"]]) {
        invalid.expr = expr;
        const response = await server.handleRequest("/api/reports/events/query", { method: "POST", body: state });
        assert.equal(response.status, 400);
        const error = await response.json();
        assert.equal(error.details, `tables.events.composables[2].computed[1].expr: ${reason}`);
    }
});

test("calendar validation responses retain the document path alongside localized errors", async () => {
    const { server, state } = await events();
    state.range.to = state.range.from;
    const response = await server.handleRequest("/api/reports/events/query", { method: "POST", body: state });
    assert.equal(response.status, 400);
    const error = await response.json();
    assert.equal(error.code, "IR-1201");
    assert.equal(error.details, "range.to: to must be later than from");
});

test("calendar column, setting and composable errors identify their document paths", async () => {
    const { server, definition, calendar, state } = await events();
    const cases = [
        ["start", null, "start requires a column"], ["start", "?", "unknown column '?'"],
        ["start", "title", "start must be a filterable and sortable date column"],
        ["end", "cat", "end must be a filterable date column"],
        ["title", null, "title requires a column"], ["title", "data", "title must be a text, number, date or bool column"],
        ["category", "end_date", "category must be a text, number or bool column"],
        ["layout", "day", "layout must be month, week or list"], ["weekStart", "friday", "weekStart must be monday or sunday"],
    ];
    for (const [field, value, message] of cases) {
        const previous = calendar[field];
        calendar[field] = value;
        await assert.rejects(server.query("events", state), { message: `tables.events.composables[0].${field}: ${message}` });
        calendar[field] = previous;
    }
    for (const kind of ["select", "sort", "aggregate", "highlight", "break", "group", "pivot", "chart", "calendar"]) {
        state.tables.events.composables.push(kind === "chart" ? { kind, type: "line", label: "title", values: [{ id: "ir91", fn: "count" }] } : { kind });
        const errorPath = ["group", "pivot", "chart"].includes(kind) ? 0 : 2;
        await assert.rejects(server.query("events", state), e => e.message.startsWith(`tables.events.composables[${errorPath}]:`));
        state.tables.events.composables.pop();
    }
    for (const [column, field, policy] of [["START_DATE", "start", { sortable: false }], ["start_DATE", "start", { filterable: false }], ["end_date", "end", { filterable: false }]]) {
        server.registerReport({ ...definition, columns: { [column]: policy } });
        await assert.rejects(server.query("events", state), e => e.message.startsWith(`tables.events.composables[0].${field}:`));
    }
});

test("calendar range checks civil dates and 400-day span only on its own active table", async () => {
    const { server, state } = await events();
    for (const [from, to, field] of [[undefined, "2026-01-01", "from"], ["2026-02-29", "2026-03-01", "from"],
        ["2026-01-01", undefined, "to"], ["2025-01-01", "2026-02-06", "to"], ["2026-01-01", "2026-01-01", "to"],
        ["2026-01-02", "2026-01-01", "to"], ["0000-01-01", "0001-01-01", "from"]]) {
        state.range = { from, to };
        await assert.rejects(server.query("events", state), e => e.message.startsWith(`range.${field}:`));
    }
    state.range = { from: "2025-01-01", to: "2026-02-05" };
    assert.equal((await server.query("events", state)).totalRows, 4);
    state.range = { from: "invalid" };
    state.tables.rows = { from: "events" };
    state.activeTable = "rows";
    const result = await server.query("events", state);
    assert.equal(result.totalRows, 5);
    assert.ok(!Object.hasOwn(result.document, "range"));
    assert.ok(result.columns.some(c => c.name === "notes"));
});

test("saving, updating, seeding and loading a calendar omit its request range", async () => {
    const { server, state } = await events();
    const store = server.savedReports;
    const saved = store.save("events", { title: "Events", state });
    assert.ok(!Object.hasOwn(store.reports.get(saved.id).state, "range"));
    store.update(saved.id, { state });
    assert.ok(!Object.hasOwn(store.reports.get(saved.id).state, "range"));
    store.ensureDefault("events", state);
    assert.ok(!Object.hasOwn(store.reports.get(store.defaultReportIds.get("events")).state, "range"));

    store.reports.get(saved.id).state.range = { from: "invalid" };
    const loaded = await server.loadDocument("events", saved.id);
    assert.equal(loaded.summary.id, saved.id);
    assert.ok(!Object.hasOwn(loaded.result.document, "range"));
    assert.equal(loaded.result.totalRows, 4);
    store.update(saved.id, { title: "Renamed" });
    assert.ok(!Object.hasOwn(store.reports.get(saved.id).state, "range"));
    assert.deepEqual(state.range, { from: "2026-01-10", to: "2026-01-11" });
});

test("saving an active calendar validates its columns before changing a stored view", async () => {
    const { server, state, calendar } = await events();
    const save = (path, method, body) => server.handleRequest("/api/reports/" + path, { method, body: JSON.stringify(body) });
    const original = await (await save("events/saved", "POST", { title: "Original", state })).json();
    calendar.start = "missing";
    for (const result of [await save("events/saved", "POST", { title: "Invalid", state }),
        await save(String(original.id), "PUT", { title: "Changed", isDefault: true, state })]) {
        assert.equal(result.status, 400);
        assert.deepEqual((await result.json()).validation["tables.events.composables[0].start"], ["unknown column 'missing'"]);
    }
    assert.deepEqual(server.savedReports.list("events"), [original]);
});

test("calendar CSV and HTML export all filtered days up to maxRows, and category LOV ignores the period", async () => {
    const { server, definition, state, calendar } = await events();
    calendar.category = "id";
    state.tables.events.composables.push(
        { kind: "labels", labels: { start_date: "Starts", end_date: "Ends", id: "Category" } },
        { kind: "formats", formats: { id: { mask: "000" } } });
    const csv = await server.createCsvExport("events", state);
    assert.equal(csv.truncated, false);
    assert.match(csv.content, /Starts,Ends,Title,Category/);
    assert.match(csv.content, /outside,004/);
    assert.doesNotMatch(csv.content, /filtered|unsearched/);
    const html = await server.createHtmlExport("events", state);
    assert.match(html, />Starts<\/th>/);
    assert.match(html, />004<\/td>/);
    assert.match(html, />outside<\/td>/);

    state.range.from = "invalid";
    const lov = await server.lov("events", { document: state, table: "events", column: "id" });
    assert.deepEqual(lov.items, [1, 2, 3, 4, 5]);
    server.registerReport({ ...definition, maxRows: 3 });
    const limited = await server.createCsvExport("events", state);
    assert.equal(limited.truncated, true);
    assert.equal(limited.content.trimEnd().split("\r\n").length, 4);
    await assert.rejects(server.createHtmlExport("events", state), /exceeds the export row limit/);
    server.registerReport({ ...definition, maxRows: 0 });
    assert.equal((await server.createCsvExport("events", state)).content, csv.content);

    state.tables.points = { from: "definition", composables: [
        { kind: "chart", type: "bar", label: "start_date", values: [{ id: "ir91", col: "id" }] },
    ] };
    state.tables.events = { from: "points", composables: [{ kind: "calendar", start: "start_date", title: "ir91" }] };
    state.search = "";
    assert.doesNotMatch(await server.createHtmlExport("events", state), /<caption>Chart data<\/caption>/);
});
