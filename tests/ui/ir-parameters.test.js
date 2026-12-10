import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { parameterNumberText, parseParameterNumber, parseReportJson, stringifyReportJson } from "../../src/shared/report-json.js";
import { translate } from "../../src/client/core/localization.js";
import { periodPreset, renderParameters } from "../../src/client/report/render/parameters.js";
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
        lastResult: { document: { parameters: { region: null }, asOf: "2026-02-03T05:12:00Z" } } };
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
    const formatted = new Intl.DateTimeFormat(w.locale, { dateStyle: "medium", timeStyle: "short", timeZone: w.schema.timeZone })
        .format(new Date(w.lastResult.document.asOf));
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
