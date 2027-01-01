// What a keyboard or screen reader user gets from the packaged report: spoken results, names, roles and focus. Runs
// the shipped bundle against a small server that searches, pages and projects columns as the real one does.

import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { reportControlNames } from "../../src/client/report/schema.js";
import { composableOf, composables, hydratedResult, reportState, settle } from "./report-state-fixture.js";

const window = new Window({ url: "https://host.example/dashboard" });
function Option(text = "", value = "", defaultSelected = false, selected = false) {
    const option = window.document.createElement("option");
    Object.assign(option, { text, value, defaultSelected, selected });
    return option;
}
Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot,
    customElements: window.customElements,
    Option,
    Node: window.Node,
    requestAnimationFrame: callback => setTimeout(callback, 0),
});

const columns = [
    { name: "ID", label: "ID", type: "number" },
    { name: "CITY", label: "City", type: "text" },
    { name: "OPENED", label: "Opened", type: "date" },
];
const cities = ["Ottawa", "Québec", "Halifax", "Regina", "Victoria"];
const allRows = cities.map((CITY, index) => ({ ID: index + 1, CITY, OPENED: "2026-08-07T14:30:00" }));
const requests = [];
let schemaExtras = {};

/** Answers a document with the rows its search, page and column selection leave. */
function answer(state) {
    const size = state.page?.size ?? 2;
    const index = state.page?.index ?? 1;
    const found = allRows.filter(row => row.CITY.toLowerCase().includes((state.search ?? "").toLowerCase()));
    const selected = composableOf(state, "select")?.columns;
    const shown = selected ? columns.filter(column => selected.includes(column.name)) : columns;
    return hydratedResult(
        { ...state, page: { index, size } },
        {
            columns: shown,
            rows: size === 0 ? found : found.slice((index - 1) * size, index * size),
            page: { index, size },
            totalRows: found.length,
            elapsedMs: 3,
        });
}

const json = value => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
const defaultState = () => ({ ...reportState(), page: { index: 1, size: 2 } });
globalThis.fetch = async (url, options = {}) => {
    const path = new URL(String(url), window.location.href).pathname;
    if (path.endsWith("/schema")) return json({
        title: "Offices",
        defaultState: defaultState(),
        limits: { defaultPageSize: 2, maxPageSize: 100 },
        columns,
        features: [...reportControlNames],
        capabilities: { aggregateFunctions: {}, expressionFunctions: [] },
        ...schemaExtras,
    });
    if (path.endsWith("/whoami")) return json({ identity: "reader" });
    if (path.endsWith("/default")) return json({ summary: null, result: answer(defaultState()) });
    if (path.endsWith("/lov")) return json({ table: "base", column: "CITY", type: "text", items: cities, truncated: false });
    if (path.endsWith("/query")) {
        const state = JSON.parse(options.body);
        requests.push(state);
        return json(answer(state));
    }
    if (path.endsWith("/offices")) return json([]);
    return new Response(null, { status: 404 });
};

await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");

async function mount(t, attributes = {}) {
    const report = document.createElement("interactive-report");
    for (const [name, value] of Object.entries({ report: "offices", "api-base": "/reports-api", lang: "en", ...attributes }))
        report.setAttribute(name, value);
    document.body.append(report);
    t.after(() => report.remove());
    await settle(() => report.shadowRoot.querySelector("tbody tr.ir-row"));
    return report;
}

const $ = (report, selector) => report.shadowRoot.querySelector(selector);
const $$ = (report, selector) => [...report.shadowRoot.querySelectorAll(selector)];
const idle = report => settle(() => $(report, "[part~=surface]").getAttribute("aria-busy") === "false");
/** Runs a control and waits for the query it causes to be rendered. */
async function afterQuery(report, action) {
    const before = requests.length;
    action();
    await settle(() => requests.length > before);
    await idle(report);
    await new Promise(resolve => setTimeout(resolve, 0));
}
const pageButton = (report, name) => $(report, `[part~=pager] button[aria-label="${name}"]`);
const status = report => $(report, "[part~=surface] > .ir-sr-only[role=status]");
async function search(report, text) {
    $(report, 'input[type="search"]').value = text;
    await afterQuery(report, () =>
        $(report, 'form[role="search"]').dispatchEvent(new window.Event("submit", { cancelable: true })));
}

test("a search, a page change and an empty result are announced, and the first load is not", async t => {
    const report = await mount(t);
    const region = status(report);
    assert.equal(region.textContent, "", "the page's own load is announcement enough");

    await afterQuery(report, () => pageButton(report, "Next page").click());
    assert.equal(region.textContent, "3 – 4 of 5 rows");
    assert.equal(status(report), region, "the live region is one element for the life of the report");

    await search(report, "ottawa");
    const first = region.textContent;
    assert.match(first, /^1 – 1 of 1 /);
    await search(report, "regina");
    assert.notEqual(region.textContent, first, "the same text again must still change the region, or nothing is said");
    assert.equal(region.textContent.trim(), first.trim());

    await search(report, "nowhere");
    assert.equal(region.textContent, "No data found.");
    report.emptyMessage = "No office matches.";
    await search(report, "nobody");
    assert.equal(region.textContent, "No office matches.");

    report.setAttribute("report", "offices-archive");
    await settle(() => region.textContent === "" || !region.isConnected);
});

test("edits combined into one follow-up query are announced once, with the final result", async t => {
    const report = await mount(t);
    const region = status(report);
    const said = [];
    const observer = new window.MutationObserver(() => said.push(region.textContent));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    t.after(() => observer.disconnect());
    await afterQuery(report, () => {
        pageButton(report, "Next page").click();
        pageButton(report, "Last page").click();
    });
    await settle(() => region.textContent !== "");
    assert.deepEqual([...new Set(said)], ["5 – 5 of 5 rows"]);
});

test("the results table is named by the heading, shown or not", async t => {
    const report = await mount(t);
    const name = () => $(report, "#" + $(report, "table.ir-table").getAttribute("aria-labelledby")).textContent;
    assert.equal($(report, "[part~=heading]").hidden, true);
    assert.equal(name(), "Offices", "without a heading the report's own title names the table");
    report.reportTitle = "Regional offices";
    assert.equal($(report, "[part~=heading]").hidden, false);
    assert.equal(name(), "Regional offices");
});
