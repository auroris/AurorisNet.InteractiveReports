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
    assert.equal(first, "1 – 1 of 1 row");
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

const activeName = report => {
    const active = report.shadowRoot.activeElement;
    return active?.getAttribute("aria-label") ?? active?.textContent.trim() ?? null;
};
/** Opens a menu from its control and returns the entry with the label. */
function menuEntry(report, control, label) {
    control.focus();
    control.click();
    const entry = $$(report, ".ir-menu-item").find(item => item.querySelector(".ir-menu-label").textContent === label);
    assert.ok(entry, `the menu offers ${label}`);
    return entry;
}
const heading = (report, name) =>
    $$(report, "thead th button").find(button => button.textContent.replace(/[▲▼]/, "").trim() === name);

test("the page buttons pass the keyboard to each other when they disable themselves", async t => {
    const report = await mount(t);
    const press = async name => {
        pageButton(report, name).focus();
        await afterQuery(report, () => pageButton(report, name).click());
    };
    await press("Next page");
    assert.equal(activeName(report), "Next page", "there is a third page to go to");
    await press("Next page");
    assert.equal(pageButton(report, "Next page").disabled, true);
    assert.equal(activeName(report), "Previous page");
    await press("First page");
    assert.equal(activeName(report), "Next page");
    await press("Last page");
    assert.equal(activeName(report), "Previous page");
});

test("a page move leaves alone a person who has gone on to another control", async t => {
    const report = await mount(t);
    const outside = document.body.appendChild(document.createElement("input"));
    t.after(() => outside.remove());
    await afterQuery(report, () => {
        pageButton(report, "Last page").focus();
        pageButton(report, "Last page").click();
        outside.focus();
    });
    assert.equal(document.activeElement, outside);
});

test("removing a chip moves the keyboard to the chip that follows, then to Actions", async t => {
    const report = await mount(t);
    const state = report.getReportDocument();
    state.search = "a";
    state.tables.base.composables = composables({ filters: [{ expr: "ID > 0" }], breaks: ["CITY"] });
    await report.submitReportDocument(state);
    await idle(report);
    const takeAway = async name => {
        const button = $(report, `[part~=chips] button[aria-label="${name}"]`);
        button.focus();
        await afterQuery(report, () => button.click());
    };
    await takeAway("Remove Search “a”");
    assert.equal(activeName(report), "Remove Filter ID > 0");
    await takeAway("Remove Break City");
    assert.equal(activeName(report), "Remove Filter ID > 0", "the last chip has none after it");
    await takeAway("Remove Filter ID > 0");
    assert.equal(activeName(report), "Actions");
});

test("hiding a column or breaking on it from its own menu moves the keyboard to a neighbouring heading", async t => {
    const report = await mount(t);
    await afterQuery(report, () => menuEntry(report, heading(report, "City"), "Hide Column").click());
    assert.equal(heading(report, "City"), undefined);
    assert.equal(activeName(report), "Opened");
    await afterQuery(report, () => menuEntry(report, heading(report, "Opened"), "Control Break").click());
    assert.equal(activeName(report), "ID", "the last column has no heading after it");
});

test("the chosen page size and search column are radio choices that say which one holds", async t => {
    const report = await mount(t);
    const choices = scope => $$(report, scope + " > [role=menuitemradio]").map(item =>
        [item.querySelector(".ir-menu-label").textContent, item.getAttribute("aria-checked")]);
    menuEntry(report, $(report, '[aria-label="Choose search column"]'), "City");
    assert.deepEqual(choices(".ir-popup"), [["All Text Columns", "true"], ["ID", "false"], ["City", "false"], ["Opened", "false"]]);
    menuEntry(report, $(report, '[part~=toolbar] > button[aria-haspopup="menu"]'), "Pagination").click();
    assert.deepEqual(choices(".ir-submenu").filter(([, checked]) => checked === "true"), [["2", "true"]]);
    assert.equal($$(report, '[role="menuitem"][aria-checked]').length, 0, "an ordinary command has no state");
});

test("the buttons of Select Columns are named by what they do", async t => {
    const report = await mount(t);
    menuEntry(report, $(report, '[part~=toolbar] > button[aria-haspopup="menu"]'), "Columns…").click();
    const named = $$(report, ".ir-dialog-body button").map(button => [button.textContent, button.getAttribute("aria-label")]);
    assert.deepEqual(named, [["›", "Display selected"], ["‹", "Hide selected"], ["»", "Display all"], ["«", "Hide all"],
        ["↑", "Move up"], ["↓", "Move down"]]);
});

test("the value picker is a named list with one tab stop that the arrow keys walk", async t => {
    const report = await mount(t);
    menuEntry(report, heading(report, "City"), "Filter by Value…").click();
    await settle(() => $(report, '[role="listbox"]'));
    const list = $(report, '[role="listbox"]');
    assert.equal(list.getAttribute("aria-label"), "City Values");
    assert.equal($(report, '.ir-dialog-body [aria-live="polite"]').textContent, "5 values", "the end of loading is spoken");
    const options = [...list.children];
    const stops = () => options.filter(option => option.tabIndex === 0).map(option => option.textContent);
    const press = async key => {
        report.shadowRoot.activeElement.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        await new Promise(resolve => setTimeout(resolve, 5));
    };
    assert.deepEqual(stops(), ["Ottawa"]);
    assert.equal(report.shadowRoot.activeElement.type, "search");
    await press("ArrowDown");
    assert.equal(activeName(report), "Ottawa", "the arrow key leads from the search box into the list");
    await press("ArrowDown");
    assert.equal(activeName(report), "Québec");
    assert.deepEqual(stops(), ["Québec"], "Tab returns to the value the keyboard left");
    await press("End");
    assert.equal(activeName(report), "Victoria");
    await press("ArrowDown");
    assert.equal(activeName(report), "Victoria");
    await press("Home");
    await press("ArrowUp");
    assert.equal(report.shadowRoot.activeElement.type, "search");
});
