import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { parameterNumberText, parseParameterNumber, parseReportJson, stringifyReportJson } from "../../src/shared/report-json.js";
import { translate } from "../../src/client/core/localization.js";
import { cutoffParts, periodPreset, renderParameters } from "../../src/client/report/render/parameters.js";
import { reportControlNames } from "../../src/client/report/schema.js";
import { invalidateChangedSchemas } from "../../src/client/report/state.js";
import { hydratedResult, reportState } from "./report-state-fixture.js";

const window = new Window({ url: "https://host.example/report" });
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot, customElements: window.customElements, requestAnimationFrame: fn => setTimeout(fn, 0) });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

async function until(predicate) {
    for (let i = 0; i < 200 && !predicate(); i++) await tick();
    assert.ok(predicate());
}

function enter(control, value) {
    control.value = value;
    control.dispatchEvent(new window.Event(control.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
}

test("presets use inclusive civil months across leap years and all four quarter boundaries", () => {
    assert.deepEqual(periodPreset("2024-02-20", "thisMonth"), { from: "2024-02-01", to: "2024-02-29" });
    assert.deepEqual(periodPreset("2100-03-01", "lastMonth"), { from: "2100-02-01", to: "2100-02-28" });
    assert.deepEqual(periodPreset("2026-01-31", "lastMonth"), { from: "2025-12-01", to: "2025-12-31" });
    for (const [day, from, to] of [
        ["2026-02-11", "2025-10-01", "2025-12-31"], ["2026-04-01", "2026-01-01", "2026-03-31"],
        ["2026-09-30", "2026-04-01", "2026-06-30"], ["2026-11-15", "2026-07-01", "2026-09-30"],
    ]) assert.deepEqual(periodPreset(day, "lastQuarter"), { from, to });
});

test("the cutoff uses the server's offset, so the browser never needs the zone's name", () => {
    const utc = instant => new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })
        .format(new Date(instant));
    assert.deepEqual(cutoffParts("en", "2026-12-13T04:00:00Z", "Office Time", -360),
        { asOf: utc("2026-12-12T22:00:00Z"), timeZone: "Office Time" });
    assert.deepEqual(cutoffParts("en", "2026-07-01T00:00:00Z", "Asia/Kathmandu", 345),
        { asOf: utc("2026-07-01T05:45:00Z"), timeZone: "Asia/Kathmandu" });
    assert.deepEqual(cutoffParts("en", "2026-07-01T06:00:00Z", "Asia/Tokyo", 0),
        { asOf: utc("2026-07-01T06:00:00Z"), timeZone: "Asia/Tokyo" });
    assert.deepEqual(cutoffParts("en", "2026-07-01T06:00:00Z", "America/Edmonton", undefined),
        { asOf: utc("2026-07-01T06:00:00Z"), timeZone: "UTC" });
    assert.deepEqual(cutoffParts("en", "2026-12-13T04:00:00Z", "Office Time", null),
        { asOf: utc("2026-12-13T04:00:00Z"), timeZone: "UTC" });
});

test("native fields retain pending edits, validate locally, and adopt server values and localized cutoff", async t => {
    const host = document.body.appendChild(document.createElement("div"));
    t.after(() => host.remove());
    const root = host.attachShadow({ mode: "open" });
    const slot = root.appendChild(document.createElement("div"));
    const choices = [{ value: "W", label: "West" }, { value: "E", label: "East" }];
    const period = { from: "2026-02-01", to: "2026-02-28" };
    const specs = [
        { name: "period", label: "Period", type: "period", default: period },
        { name: "elements", label: "Customer", type: "text", required: true, default: "A" },
        { name: "units", label: "Units", type: "number", default: 0 },
        { name: "visit", label: "Visit", type: "date", default: null },
        { name: "region", label: "Region", type: "text", choices, default: "W" },
        { name: "requiredRegion", label: "Required region", type: "text", choices, required: true, default: "E" },
    ];
    const sent = [];
    const w = { locale: "fr-CA", t: (key, args) => translate("fr-CA", key, args), applyParameters: values => sent.push(values),
        schema: { parameters: specs, timeZone: "America/Edmonton", today: "2026-02-03" },
        lastResult: { asOfOffsetMinutes: -420, document: { parameters: { region: null }, asOf: "2026-02-03T05:12:00Z" } } };
    renderParameters(w, slot);
    const bar = root.querySelector("[part=parameters]");
    assert.equal(bar.getAttribute("aria-label"), "Paramètres du rapport");
    assert.equal(bar.querySelector("fieldset legend").textContent, "Period");
    const fields = [...bar.querySelectorAll("input,select")];
    assert.deepEqual(fields.map(el => el.closest("label").querySelector("span").textContent),
        ["Du", "Au", "Customer", "Units", "Visit", "Region", "Required region"]);
    const [from, to, customer, units, visit, region, requiredRegion] = fields;
    assert.deepEqual(fields.map(el => el.value), ["2026-02-01", "2026-02-28", "A", "0", "", "", "E"]);
    assert.deepEqual([...region.options].map(el => el.value), ["", "W", "E"]);
    assert.deepEqual([...requiredRegion.options].map(el => el.value), ["W", "E"]);
    assert.deepEqual([from.type, customer.type, units.type, visit.type], ["date", "text", "number", "date"]);
    const formatted = new Intl.DateTimeFormat(w.locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })
        .format(new Date("2026-02-02T22:12:00Z"));
    assert.ok(bar.textContent.includes("Données en date du " + formatted + " (America/Edmonton)"));
    const button = key => [...bar.querySelectorAll("button")].find(b => b.textContent === w.t(key));
    const status = bar.querySelector("[role=status]");
    enter(customer, "  ");
    button("common.apply").click();
    await tick();
    assert.equal(sent.length, 0);
    assert.equal(root.activeElement, customer);
    assert.equal(customer.getAttribute("aria-invalid"), "true");
    assert.equal(bar.querySelector("[role=alert]").id, customer.getAttribute("aria-describedby"));
    enter(customer, " New customer ");
    enter(to, "");
    button("common.apply").click();
    assert.equal(root.activeElement, to);
    enter(to, "2026-01-01");
    button("common.apply").click();
    await tick();
    assert.equal(bar.querySelector("[role=alert]").textContent, w.t("parameters.periodOrder", { label: "Period" }));
    enter(units, "12.5");
    enter(visit, "2026-02-10");
    enter(region, "E");
    await tick();
    renderParameters(w, slot);
    assert.equal(status.textContent, w.t("parameters.changed"));
    assert.equal(sent.length, 0);
    button("parameters.lastQuarter").click();
    assert.deepEqual(sent[0], { period: { from: "2025-10-01", to: "2025-12-31" },
        elements: "New customer", units: 12.5, visit: "2026-02-10", region: "E", requiredRegion: "E" });
    button("menu.reset").click();
    assert.deepEqual(sent[1], { period, elements: "A", units: 0, visit: null, region: "W", requiredRegion: "E" });
    w.lastResult = { document: { parameters: { ...sent[1], region: null, elements: "Accepted" }, asOf: "2026-02-05T18:00:00Z" } };
    renderParameters(w, slot);
    await tick();
    assert.equal(status.textContent, "");
    assert.equal(customer.value, "Accepted");
    assert.equal(region.value, "");
    w.schema = { ...w.schema, parameters: [] };
    renderParameters(w, slot);
    assert.ok(slot.hidden);
    assert.equal(slot.querySelector("[part=parameters]"), null);
});

const schemaFor = (state, specs) => ({ defaultState: state,
    columns: [{ name: "ID", label: "ID", type: "number" }], parameters: specs,
    timeZone: "America/Edmonton", today: "2026-02-01", features: [...reportControlNames], limits: { defaultPageSize: 25 } });

test("an element recovers its requested document after required-parameter validation without querying on edits", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const state = reportState();
    state.tables.detail = { from: "base", composables: [], schema: [{ name: "ID", type: "number" }] };
    state.activeTable = "detail";
    state.search = "pending";
    state.asOf = "2026-01-15T00:00:00Z";
    const schema = schemaFor(state, [{ name: "owner", type: "text", label: "Owner", required: true, default: null }]);
    const queries = [];
    t.mock.method(globalThis, "fetch", async (url, options = {}) => {
        if (String(url).endsWith("/schema")) return json(schema);
        if (String(url).endsWith("/query")) {
            const doc = JSON.parse(options.body);
            queries.push(doc);
            if (!doc.parameters?.owner) return json({ code: "IR-1201", title: "Report state failed validation",
                validation: { "parameters.owner": ["a value is required"] } }, 400);
            return json(hydratedResult({ ...doc, asOf: "2026-02-01T00:00:00Z" }));
        }
        return json(String(url).endsWith("/whoami") ? {} : []);
    });
    const report = document.createElement("interactive-report");
    report.initialDocument = state;
    report.setAttribute("initial-page-size", "17");
    report.setAttribute("api-base", "/api");
    report.setAttribute("report", "orders");
    document.body.append(report);
    t.after(() => report.remove());
    const root = report.shadowRoot;
    await until(() => root.querySelector("[role=alert]")?.textContent.includes("validation"));
    const bar = root.querySelector("[part=parameters]");
    const owner = bar.querySelector("input");
    enter(owner, "Ada");
    await tick();
    assert.equal(queries.length, 1);
    assert.match(bar.querySelector("[role=status]").textContent, /Parameters changed/);
    const accepted = new Promise(resolve => report.addEventListener("ir-query-complete", resolve, { once: true }));
    owner.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await accepted;
    await tick();
    assert.equal(bar.querySelector("[role=status]").textContent, "");
    assert.equal(queries.length, 2);
    assert.deepEqual(queries[1].parameters, { owner: "Ada" });
    assert.equal(queries[1].activeTable, "detail");
    assert.equal(queries[1].search, "pending");
    assert.deepEqual(queries[1].page, { index: 1, size: 17 });
    assert.equal(queries[1].tables.detail.schema, null);
    assert.equal(Object.hasOwn(queries[1], "asOf"), false);
    assert.equal(report.getReportDocument().asOf, "2026-02-01T00:00:00Z");
    assert.equal(root.querySelector("[role=alert]").textContent, "");
    assert.ok(!bar.textContent.includes("Data through"));
});

test("applying parameters after schema discovery survives a later response from the initial default load", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const state = reportState();
    const schema = schemaFor(state, [{ name: "tag", type: "text", label: "Tag", default: "initial" }]);
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    t.mock.method(globalThis, "fetch", async (url, options = {}) => {
        if (String(url).endsWith("/default")) return delayed;
        if (String(url).endsWith("/schema")) return json(schema);
        if (String(url).endsWith("/query")) return json(hydratedResult({ ...JSON.parse(options.body), asOf: "2026-02-02T12:00:00Z" }));
        return json(String(url).endsWith("/whoami") ? {} : []);
    });
    const report = document.createElement("interactive-report");
    report.setAttribute("api-base", "/api");
    report.setAttribute("report", "orders");
    document.body.append(report);
    t.after(() => report.remove());
    const root = report.shadowRoot;
    await until(() => root.querySelector("[part=parameters] input"));
    const bar = root.querySelector("[part=parameters]");
    enter(bar.querySelector("input"), "new");
    const accepted = new Promise(resolve => report.addEventListener("ir-query-complete", resolve, { once: true }));
    bar.querySelector("[type=submit]").click();
    await accepted;
    assert.equal(report.getReportDocument().asOf, "2026-02-02T12:00:00Z");
    const old = hydratedResult({ ...state, parameters: { tag: "old" }, asOf: "2026-02-01T12:00:00Z" });
    release(json({ summary: null, state: old.document, result: old }));
    await tick();
    assert.equal(report.getReportDocument().parameters.tag, "new");
    assert.equal(bar.querySelector("input").value, "new");
});

test("an edited decimal stays exact through the input, query events, public document and rollback", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const initial = "9007199254740993.01", edited = "9007199254740993.02", hostValue = "-9007199254740993.001";
    const state = { ...reportState(), parameters: { amount: parseParameterNumber(initial) } };
    const schema = schemaFor(state, [{ name: "amount", type: "number", label: "Amount", default: parseParameterNumber(initial) }]);
    const before = [], complete = [], bodies = [];
    const response = body => new Response(stringifyReportJson(body), { headers: { "Content-Type": "application/json" } });
    t.mock.method(globalThis, "fetch", async (url, options = {}) => {
        if (String(url).endsWith("/schema")) return response(schema);
        if (String(url).endsWith("/query")) {
            const doc = parseReportJson(options.body);
            bodies.push(options.body);
            if (doc.search === "fail") return json({ code: "IR-1201", title: "Report state failed validation" }, 400);
            return response(hydratedResult({ ...doc, asOf: "2026-02-02T12:00:00Z" }));
        }
        return json(String(url).endsWith("/whoami") ? {} : []);
    });
    const report = document.createElement("interactive-report");
    report.initialDocument = state;
    report.initialDocument.parameters.amount = 0;
    report.setAttribute("api-base", "/api");
    report.setAttribute("report", "orders");
    report.addEventListener("ir-before-query", event => before.push(event.detail));
    report.addEventListener("ir-query-complete", event => complete.push(event.detail));
    document.body.append(report);
    t.after(() => report.remove());
    await until(() => complete.length === 1);
    const getAmount = doc => parameterNumberText(doc.parameters.amount);
    assert.equal(getAmount(report.initialDocument), initial);
    assert.equal(getAmount(report.getReportDocument()), initial);
    const bar = report.shadowRoot.querySelector("[part=parameters]");
    const amount = bar.querySelector("input[type=number]");
    assert.equal(amount.value, initial);
    enter(amount, edited);
    bar.querySelector("[type=submit]").click();
    await until(() => complete.length === 2);
    assert.equal(getAmount(before.at(-1).document), edited);
    assert.equal(getAmount(complete.at(-1).result.document), edited);
    assert.ok(bodies.at(-1).includes('"amount":' + edited));
    assert.equal(amount.value, edited);
    complete.at(-1).document.parameters.amount = 0;
    assert.equal(getAmount(report.getReportDocument()), edited);

    const hostDocument = report.getReportDocument();
    hostDocument.parameters.amount = parseParameterNumber(hostValue);
    const submitted = await report.submitReportDocument(hostDocument);
    assert.equal(getAmount(submitted.document), hostValue);
    submitted.document.parameters.amount = 0;
    before.at(-1).document.parameters.amount = 1;
    assert.equal(getAmount(report.getReportDocument()), hostValue);
    assert.equal(amount.value, hostValue);
    await assert.rejects(report.submitReportDocument({ ...hostDocument, search: "fail", parameters: { amount: 0 } }));
    assert.equal(getAmount(report.getReportDocument()), hostValue);
    assert.equal(amount.value, hostValue);
});

test("the public document preserves an older host codec's decimal across the bundled viewer boundary", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const native = Object.getOwnPropertyDescriptor(JSON, "rawJSON");
    if (native) {
        Object.defineProperty(JSON, "rawJSON", { ...native, value: undefined });
        t.after(() => Object.defineProperty(JSON, "rawJSON", native));
    }
    const amount = parseParameterNumber("9007199254740993.01");
    assert.ok(Object.isFrozen(amount));
    const report = document.createElement("interactive-report");
    report.initialDocument = { parameters: { amount } };
    const copy = report.initialDocument;
    assert.equal(parameterNumberText(copy.parameters.amount), "9007199254740993.01");
    assert.equal(stringifyReportJson(copy), '{"parameters":{"amount":9007199254740993.01}}');

    const [brand] = Object.getOwnPropertySymbols(amount);
    const marked = (object, token) => Object.freeze(Object.defineProperty(object, brand, { value: token }));
    report.initialDocument = { parameters: {
        malformed: marked(Object(1), "1.2.3"), mismatch: marked(Object(2), "30"), ordinary: marked({}, "4"),
    } };
    assert.deepEqual(report.initialDocument.parameters, { malformed: 1, mismatch: 2, ordinary: {} });
    if (native) {
        Object.defineProperty(JSON, "rawJSON", native);
        report.initialDocument = copy;
        assert.equal(stringifyReportJson(report.initialDocument), '{"parameters":{"amount":9007199254740993.01}}');
    }
});

test("schema invalidation distinguishes exact decimal changes and equivalent exponent notation", () => {
    const make = token => ({ ...reportState(), parameters: { scale: parseParameterNumber(token) } });
    const compare = (left, right) => {
        const after = make(right);
        after.tables.base.schema = [{ name: "Measured" }];
        return invalidateChangedSchemas(make(left), after).tables.base.schema;
    };
    assert.deepEqual(compare("9007199254740993.0", "9.007199254740993e15"), [{ name: "Measured" }]);
    assert.equal(compare("9007199254740993.1", "9007199254740993.2"), null);
});

function newParameterReport(t, family, attributes = {}) {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", family);
    report.setAttribute("api-base", "/api/reports");
    for (const [name, value] of Object.entries(attributes)) report.setAttribute(name, value);
    t.after(() => report.remove());
    return report;
}

const wire = body => new Response(stringifyReportJson(body), { headers: { "Content-Type": "application/json" } });

test("followers wait for accepted source values, filter by name and keep an exact decimal and cutoff", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const state = reportState();
    const cutoff = "2026-02-01T08:00:00.1234567Z";
    const original = "9007199254740993.10";
    const amount = parseParameterNumber(original);
    const sourceState = { ...state, parameters: { scale: amount, sourceOnly: "hidden" }, asOf: cutoff };
    const sourceSchema = schemaFor(state, [
        { name: "scale", type: "number", label: "Scale", default: null },
        { name: "sourceOnly", type: "text", label: "Source only", default: "hidden" },
    ]);
    sourceSchema.visualizationPreview = "manual";
    sourceSchema.capabilities = { chartAggregateFunctions: {} };
    const followerSchema = schemaFor(state, [
        { name: "Scale", type: "number", label: "Scale", default: null },
        { name: "local", type: "text", label: "Local", default: "from schema" },
    ]);
    const load = deferredResponse();
    const lateSchema = deferredResponse();
    const queries = [], gets = [], exports = [];
    t.mock.method(globalThis, "fetch", async (url, options = {}) => {
        const [family, route] = String(url).split("?")[0].split("/").slice(-2);
        if (route === "query") {
            const doc = parseReportJson(options.body);
            queries.push({ family, doc });
            if (doc.activeTable === "chart") return wire(hydratedResult(doc, {
                columns: [{ name: "ID", type: "number" }, { name: "ir1", type: "number" }], rows: [{ ID: 1, ir1: 1 }],
            }));
            if (doc.search === "reject") return json({ code: "IR-1201", title: "Invalid document" }, 400);
            return wire(hydratedResult(doc));
        }
        if (route === "csv") {
            exports.push({ family, doc: parseReportJson(options.body) });
            return new Response("csv");
        }
        gets.push({ family, route });
        if (route === "schema") return family === "late" ? lateSchema.promise : wire(family === "source" ? sourceSchema : followerSchema);
        if (route === "default" && family === "source") return load.promise;
        return json(route === "whoami" ? {} : []);
    });
    const source = newParameterReport(t, "source", { id: "input-source" });
    const first = newParameterReport(t, "first", { "parameter-source": source.id });
    const csv = newParameterReport(t, "csvReport", { "download-only": "", "parameter-source": source.id, "report-title": "Send CSV" });
    const events = [];
    const collect = e => { if (e.target === source) events.push(e); };
    document.body.addEventListener("ir-parameters", collect);
    t.after(() => document.body.removeEventListener("ir-parameters", collect));
    document.body.append(source, first, csv);
    await until(() => gets.some(r => r.family === "first" && r.route === "schema")
        && gets.some(r => r.family === "csvReport" && r.route === "schema") && gets.some(r => r.route === "default"));
    assert.equal(queries.length, 0);
    assert.ok(!gets.some(r => r.family !== "source" && r.route === "default"));
    const csvButton = () => [...csv.shadowRoot.querySelectorAll("button")].find(b => b.textContent === "Send CSV");
    await until(() => csvButton());
    assert.ok(csvButton().disabled);
    load.resolve(wire({ summary: null, result: hydratedResult(sourceState) }));
    await until(() => first.shadowRoot.querySelector("tbody tr.ir-row") && !csvButton().disabled);
    assert.deepEqual(queries.map(q => q.family), ["first"]);
    assert.equal(events.length, 1);
    assert.equal(events[0].bubbles, true);
    assert.equal(events[0].composed, true);
    assert.deepEqual(Object.keys(events[0].detail).sort(), ["asOf", "parameters"]);
    assert.equal(parameterNumberText(events[0].detail.parameters.scale), original);
    assert.equal(events[0].detail.asOf, cutoff);
    assert.equal(first.shadowRoot.querySelector('[part~="parameters"]'), null);
    assert.equal(csv.shadowRoot.querySelector('[part~="parameters"],table'), null);
    const checkShared = (doc, text, asOf) => {
        assert.deepEqual(Object.keys(doc.parameters).sort(), ["Scale", "local"]);
        assert.equal(parameterNumberText(doc.parameters.Scale), text);
        assert.equal(doc.parameters.local, "from schema");
        assert.equal(doc.asOf, asOf);
    };
    checkShared(queries[0].doc, original, cutoff);
    events[0].detail.parameters.scale = 0;
    assert.equal(parameterNumberText(source.getReportDocument().parameters.scale), original);
    await csv.getExport("csv");
    checkShared(exports[0].doc, original, cutoff);
    await first.submitReportDocument({ ...first.getReportDocument(), search: "local view", parameters: {}, asOf: "2026-01-01T00:00:00Z" });
    assert.equal(queries.at(-1).doc.search, "local view");
    checkShared(queries.at(-1).doc, original, cutoff);

    const late = newParameterReport(t, "late", { "parameter-source": source.id });
    document.body.append(late);
    await until(() => gets.some(r => r.family === "late" && r.route === "schema"));
    await source.submitReportDocument({ ...sourceState, search: "ordinary view", parameters: {
        sourceOnly: "hidden", scale: parseParameterNumber("9.00719925474099310e15"),
    } });
    assert.equal(events.length, 1);
    const next = "9007199254740993.11";
    const changed = { ...sourceState, parameters: { scale: parseParameterNumber(next), sourceOnly: "hidden" } };
    await source.submitReportDocument(changed);
    await until(() => parameterNumberText(first.getReportDocument().parameters.Scale) === next);
    lateSchema.resolve(wire(followerSchema));
    await until(() => late.shadowRoot.querySelector("tbody tr.ir-row"));
    const lateQueries = queries.filter(q => q.family === "late");
    assert.equal(lateQueries.length, 1);
    checkShared(lateQueries[0].doc, next, cutoff);
    assert.equal(events.length, 2);

    // A successful preview can carry entirely different inputs without changing the source snapshot.
    source.shadowRoot.querySelector('[data-mode="chart"]').click();
    const dialog = source.shadowRoot.querySelector('[role="dialog"]');
    const label = [...dialog.querySelectorAll("label")].find(l => l.firstElementChild?.textContent === "Label");
    enter(label.querySelector("select"), "ID");
    await tick();
    source.addEventListener("ir-before-query", e => { e.detail.document.asOf = "2025-01-01T00:00:00Z"; }, { once: true });
    [...dialog.querySelectorAll("button")].find(b => b.textContent === "Preview").click();
    await until(() => queries.some(q => q.doc.asOf === "2025-01-01T00:00:00Z"));
    await until(() => dialog.querySelector("canvas"));
    assert.equal(events.length, 2);
    assert.equal(source.getReportDocument().asOf, cutoff);
    dialog.querySelector(".ir-dialog-x").click();

    const newest = "2026-02-02T01:02:03.0000001Z";
    source.addEventListener("ir-before-query", e => e.preventDefault(), { once: true });
    await source.submitReportDocument({ ...changed, asOf: newest });
    await assert.rejects(source.submitReportDocument({ ...changed, search: "reject", asOf: newest }));
    assert.equal(events.length, 2);
    late.remove();
    const count = queries.filter(q => q.family === "late").length;
    await source.submitReportDocument({ ...changed, asOf: newest });
    await until(() => first.getReportDocument().asOf === newest);
    assert.equal(events.length, 3);
    assert.equal(queries.filter(q => q.family === "late").length, count);
    first.setAttribute("parameter-source", "another-source");
    await until(() => first.shadowRoot.querySelector("[role=alert]")?.textContent.includes("another-source"));
    const firstCount = queries.filter(q => q.family === "first").length;
    const last = "2026-02-02T01:02:04.001Z";
    await source.submitReportDocument({ ...changed, asOf: last });
    assert.equal(queries.filter(q => q.family === "first").length, firstCount);
    first.setAttribute("parameter-source", source.id);
    await until(() => queries.some(q => q.family === "first" && q.doc.asOf === last));
    await csv.getExport("csv");
    checkShared(exports.at(-1).doc, next, last);
    assert.ok(!queries.some(q => q.family === "csvReport"));
});

function deferredResponse() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

test("a missing parameter source shows a localized error and never executes the follower's document", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const requests = [];
    const schema = schemaFor(reportState(), [{ name: "region", type: "text", label: "Region", default: null }]);
    t.mock.method(globalThis, "fetch", async url => {
        requests.push(String(url));
        return json(String(url).endsWith("/schema") ? schema : []);
    });
    const report = newParameterReport(t, "missing", { lang: "fr-CA", "parameter-source": "missing-source" });
    document.body.append(report);
    const alert = () => report.shadowRoot?.querySelector("[role=alert]");
    await until(() => alert()?.textContent.includes("missing-source"));
    assert.match(alert().textContent, /source/i);
    assert.doesNotMatch(alert().textContent, /was not found/i);
    assert.equal(report.shadowRoot.querySelector('[part~="parameters"]'), null);
    assert.ok(!requests.some(url => /\/(query|default)$/.test(url)));
});

test("empty and whitespace source ids leave a schema-loaded CSV follower unavailable", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const schema = { ...schemaFor(reportState(), [{ name: "region", type: "text", label: "Region" }]), title: "Orders CSV" };
    const requests = [];
    t.mock.method(globalThis, "fetch", async url => { requests.push(String(url)); return json(schema); });
    for (const id of ["", "   "]) {
        const report = newParameterReport(t, "missing", { "parameter-source": id, "download-only": "" });
        document.body.append(report);
        const button = () => report.shadowRoot?.querySelector("button");
        await until(() => button()?.textContent === schema.title);
        assert.equal(button().disabled, true);
        assert.match(report.shadowRoot.querySelector("[role=alert]").textContent, /source.*was not found/i);
        assert.equal(report.shadowRoot.querySelector('[part~="parameters"]'), null);
        await assert.rejects(report.getExport("csv"), { name: "InvalidStateError" });
    }
    assert.equal(requests.length, 2);
    assert.ok(requests.every(url => url.endsWith("/schema")));
});

test("a standalone CSV element applies its own defaults, edits and presets without a report query", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const period = { from: "2026-02-01", to: "2026-02-28" };
    const schema = { ...schemaFor(reportState(), [
        { name: "period", type: "period", label: "Period", default: period },
        { name: "region", type: "text", label: "Region", default: "ALL" },
    ]), title: "Requested CSV" };
    const requests = [], exports = [], files = [];
    let pending;
    t.mock.method(globalThis, "fetch", async (url, options = {}) => {
        requests.push(String(url));
        if (new URL(String(url), window.location.href).pathname.endsWith("/csv")) {
            exports.push(parseReportJson(options.body));
            return pending?.promise ?? new Response("csv", { headers: { "Content-Disposition": 'attachment; filename="selected.csv"' } });
        }
        return wire(String(url).endsWith("/schema") ? schema : []);
    });
    t.mock.method(window.HTMLAnchorElement.prototype, "click", function () { files.push(this.download); });
    const report = newParameterReport(t, "export", { "download-only": "" });
    report.initialDocument = { ...reportState(), parameters: { region: "NORTH" }, asOf: "2026-01-10T05:00:00Z" };
    document.body.append(report);
    const root = report.shadowRoot;
    const button = () => [...root.querySelectorAll("button")].find(b => b.textContent === schema.title);
    await until(() => button() && !button().disabled);
    const bar = root.querySelector('[part~="parameters"]');
    assert.ok(bar);
    assert.equal(root.querySelector("table,[role=toolbar]"), null);
    assert.deepEqual(requests, ["/api/reports/export/schema"]);
    await assert.rejects(report.submitReportDocument(reportState()), { name: "InvalidStateError" });
    await assert.rejects(report.getExport("html"), { name: "TypeError" });
    assert.deepEqual(requests, ["/api/reports/export/schema"]);
    await report.getExport("csv");
    assert.deepEqual(exports.at(-1).parameters, { period, region: "NORTH" });
    const region = bar.querySelector('input[type="text"]');
    enter(region, "WEST");
    bar.querySelector("[type=submit]").click();
    await tick();
    assert.equal(exports.length, 1);
    await report.getExport("csv");
    assert.deepEqual(exports.at(-1).parameters, { period, region: "WEST" });
    assert.equal(Object.hasOwn(exports.at(-1), "asOf"), false);
    const preset = [...bar.querySelectorAll("button")].find(b => b.textContent === "Last month");
    preset.click();
    await tick();
    pending = deferredResponse();
    button().click();
    await until(() => exports.length === 3);
    assert.ok(button().disabled);
    assert.deepEqual(exports[2].parameters, { period: { from: "2026-01-01", to: "2026-01-31" }, region: "WEST" });
    pending.resolve(new Response("limited", { headers: { "X-IR-Truncated": "true" } }));
    await until(() => !button().disabled);
    assert.ok([...root.querySelectorAll("[role=status]")].some(s => /cut at the row limit/i.test(s.textContent)));
    assert.deepEqual(files, []);
    pending = null;
    button().click();
    await until(() => files.length);
    assert.deepEqual(files, ["selected.csv"]);
    assert.equal(requests.filter(url => !url.includes("/csv")).length, 1);
});

test("saved followers query their saved view with the latest source cutoff and discard loads after disconnect", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const state = reportState();
    const schema = schemaFor(state, [{ name: "region", label: "Region", type: "text", default: null }]);
    const initial = { ...state, parameters: { region: "NORTH" }, asOf: "2026-02-02T12:00:00.000Z" };
    const current = { ...initial, parameters: { region: "SOUTH" }, asOf: "2026-02-02T12:01:00.001Z" };
    const sourceLoad = deferredResponse(), savedLoad = deferredResponse(), obsoleteLoad = deferredResponse();
    const requests = [];
    t.mock.method(globalThis, "fetch", async (url, options = {}) => {
        const [family, route] = String(url).split("?")[0].split("/").slice(-2);
        const doc = options.body ? parseReportJson(options.body) : null;
        requests.push({ family, route, doc });
        if (route === "schema") return json(schema);
        if (route === "default") return sourceLoad.promise;
        if (route === "8") return savedLoad.promise;
        if (route === "9") return obsoleteLoad.promise;
        if (route === "query") return json(hydratedResult(doc));
        return json(route === "whoami" ? {} : []);
    });
    const source = newParameterReport(t, "source", { id: "saved-source" });
    const active = newParameterReport(t, "saved", { "parameter-source": source.id, "saved-report": "8" });
    const obsolete = newParameterReport(t, "obsolete", { "parameter-source": source.id, "saved-report": "9" });
    document.body.append(source, active, obsolete);
    await until(() => requests.filter(r => r.route === "schema").length === 3);
    assert.ok(!requests.some(r => r.route === "8" || r.route === "9"));
    sourceLoad.resolve(json({ summary: null, result: hydratedResult(initial) }));
    await until(() => requests.some(r => r.route === "8") && requests.some(r => r.route === "9"));
    obsolete.remove();
    await source.submitReportDocument(current);
    const stale = { ...state, search: "saved view", parameters: { region: "OLD" }, asOf: "2025-01-01T00:00:00Z" };
    const file = id => json({ summary: { id, title: "Saved" }, result: hydratedResult(stale) });
    obsoleteLoad.resolve(file(9));
    savedLoad.resolve(file(8));
    await until(() => active.shadowRoot.querySelector("tbody tr.ir-row"));
    const queries = requests.filter(r => r.route === "query" && r.family !== "source");
    assert.equal(queries.length, 1);
    assert.equal(queries[0].family, "saved");
    assert.equal(queries[0].doc.search, "saved view");
    assert.deepEqual(queries[0].doc.parameters, current.parameters);
    assert.equal(queries[0].doc.asOf, current.asOf);
});

test("a follower warns when a missing saved report falls back to the default view", async t => {
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
    const state = reportState();
    const schema = schemaFor(state, [{ name: "region", type: "text", label: "Region" }]);
    const sourceState = { ...state, parameters: { region: "NORTH" }, asOf: "2026-02-02T12:00:00.000Z" };
    t.mock.method(globalThis, "fetch", async (url, options = {}) => {
        const [family, route] = String(url).split("?")[0].split("/").slice(-2);
        if (route === "schema") return json(schema);
        if (route === "8") return new Response(null, { status: 404 });
        if (route === "default") return json({ summary: null, result: hydratedResult(family === "source" ? sourceState : state) });
        if (route === "query") return json(hydratedResult(parseReportJson(options.body)));
        return json([]);
    });
    const source = newParameterReport(t, "source", { id: "fallback-source" });
    const follower = newParameterReport(t, "follower", { "parameter-source": source.id, "saved-report": "8" });
    document.body.append(source, follower);
    await until(() => follower.shadowRoot.querySelector("tbody tr.ir-row"));
    assert.equal(follower.getReportDocument().asOf, sourceState.asOf);
    assert.match(follower.shadowRoot.textContent, /saved report is no longer available/i);
});
