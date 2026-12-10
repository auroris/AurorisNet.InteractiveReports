import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { calendar as classes } from "../../src/client/.generated/styles.js";
import { modeOf, resolveView, serializeReportState } from "../../src/client/report/state.js";
import { reportControlNames } from "../../src/client/report/schema.js";
import { addDays, localDay, movePeriod } from "../../src/client/report/calendar/layout.js";

const window = new Window({ url: "https://host.example/" });
function Option(text, value) {
    const option = window.document.createElement("option");
    option.text = text;
    option.value = value;
    return option;
}
Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot, customElements: window.customElements, Node: window.Node,
    Option, requestAnimationFrame: callback => setTimeout(callback, 0) });
const grid = { from: "definition", composables: [] };
const calendar = { from: "base", composables: [{ kind: "calendar", start: "DATE", title: "TITLE", weekStart: "monday" }] };
const tables = { base: grid, events: calendar };
const seed = { activeTable: "events", tables, page: { index: 1, size: 10 } };

test("the calendar is local to its table and its visible interval stays out of a save", () => {
    const direct = { ...seed, range: { from: "2026-01-01", to: "2026-02-01" },
        tables: { base: grid, events: { ...calendar, from: "definition" }, child: { from: "events" } } };
    assert.equal(modeOf(direct), "calendar");
    assert.equal(resolveView(direct, "grid").candidate.tableId, "base");
    assert.equal(modeOf({ ...direct, activeTable: "child" }), "custom");
    assert.equal(Object.hasOwn(serializeReportState(direct), "range"), false);
    assert.ok(direct.range);
});

const columns = [{ name: "DATE", label: "Date", type: "date" }, { name: "TITLE", label: "Title", type: "text" }];
const requests = [];
let rejectRange = false;
const json = value => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
function result(doc) {
    const date = doc.range?.from || "2026-01-01";
    if (doc.tables.events.composables[0].end && doc.range) {
        const extra = [...columns, { name: "END", type: "date" }, { name: "GROUP", type: "text" }];
        const rows = ["A", "B", "C", "Trip"].map(TITLE => ({ TITLE, GROUP: "Visits", DATE: date,
            END: TITLE === "Trip" ? addDays(date, 2) : null }));
        rows.push({ TITLE: "Review", GROUP: "Appointments", DATE: date + "T14:35:00" });
        return { document: doc, columns: extra, availableColumns: extra, rows, totalRows: rows.length,
            page: { index: 1, size: 10 }, aggregates: {}, highlights: [], ignored: [] };
    }
    return { document: doc, columns, availableColumns: columns, rows: [{ DATE: date, TITLE: "First event" }],
        totalRows: 3, page: { index: 1, size: 1 }, aggregates: {}, highlights: [], ignored: [] };
}
globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url, window.location).pathname;
    if (path.endsWith("/query")) {
        const doc = JSON.parse(options.body);
        requests.push(doc);
        if (rejectRange && doc.range) return new Response("rejected range", { status: 400 });
        return json(result(doc));
    }
    if (path.endsWith("/schema")) return json({ columns, defaultState: seed, features: reportControlNames, limits: { defaultPageSize: 10 },
        capabilities: { aggregateFunctions: {}, chartAggregateFunctions: {}, expressionFunctions: [] } });
    if (path.endsWith("/whoami")) return json({ identity: "tester" });
    if (path.endsWith("/2")) return json({ summary: { id: 2, title: "Saved calendar" }, result: result(seed) });
    if (path === "/api/orders") return json([{ id: 2, title: "Saved calendar", mine: true }]);
    if (path.endsWith("/default")) return json({ summary: null, result: result(seed) });
    return json([]);
};
await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");

/** Waits for the asynchronous Preact commit or controller request. */
async function until(predicate) {
    for (let i = 0; i < 500 && !predicate(); i++) await new Promise(done => setTimeout(done, 2));
    assert.ok(predicate());
}

test("a hydrated calendar refetches its range, marks unloaded days and restores keyboard focus", async () => {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    report.setAttribute("lang", "en-GB");
    document.body.append(report);
    try {
        const root = report.shadowRoot;
        await until(() => root.querySelector("[data-day]"));
        assert.equal(requests.length, 1);
        const first = requests[0].range;
        assert.ok(root.textContent.includes("Showing 1 of 3 entries"));
        assert.ok(root.querySelector(`[data-day="${addDays(first.from, 1)}"]`).textContent.includes("Not loaded"));
        const current = localDay(new Date()), day = root.querySelector(`[data-day="${current}"]`);
        day.focus();
        day.dispatchEvent(new window.KeyboardEvent("keydown", { key: "PageDown", bubbles: true, cancelable: true }));
        await until(() => root.activeElement?.dataset.day === movePeriod(current, "month", 1));
        assert.ok(requests.at(-1).range.from > first.from);
        assert.equal(Object.hasOwn(serializeReportState(report.getReportDocument()), "range"), false);
    } finally { report.remove(); }
});

test("a rejected saved calendar range restores the previous grid and selection", async () => {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    report.initialDocument = { ...seed, activeTable: "base" };
    document.body.append(report);
    try {
        const root = report.shadowRoot;
        await until(() => root.querySelector(".ir-table tbody tr"));
        const original = report.getReportDocument();
        const saved = root.querySelector("[part~=toolbar] select") ?? root.querySelector("select");
        rejectRange = true;
        saved.value = "2";
        saved.dispatchEvent(new window.Event("change", { bubbles: true }));
        await until(() => root.querySelector(".ir-banner-error"));
        assert.deepEqual(report.getReportDocument(), original);
        assert.notEqual(saved.value, "2");
        assert.equal(root.querySelector("[part='table-container']").hidden, false);
    } finally { rejectRange = false; report.remove(); }
});

test("calendar column settings can format calendar roles without offering a column projection", async t => {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    document.body.append(report);
    t.after(() => report.remove());
    const root = report.shadowRoot;
    await until(() => root.querySelector("[data-day]"));
    [...root.querySelectorAll("button")].find(button => button.textContent === "Actions").click();
    [...root.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.includes("Column Settings")).click();
    const dialog = root.querySelector('[role="dialog"]');
    assert.ok(dialog.querySelector('input[aria-label="Format Mask"]'));
    assert.ok(![...dialog.querySelectorAll("label")].some(label => label.textContent.trim() === "Visible"));
});

test("month bars reveal an overflowed entry on its first visible day and timed week bars lead with the time", async () => {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    const doc = structuredClone(seed);
    Object.assign(doc.tables.events.composables[0], { end: "END", category: "GROUP" });
    report.initialDocument = doc;
    document.body.append(report);
    try {
        const root = report.shadowRoot;
        await until(() => root.querySelector("[data-day]"));
        const cells = root.querySelectorAll("[data-day]");
        assert.equal(cells[0].querySelector("[data-more]").textContent, "+2 more");
        const firstVisible = cells[1].querySelector("[data-entry]");
        assert.equal(firstVisible.textContent, "Trip");
        assert.equal(firstVisible.classList.contains(classes.continuation), false);
        assert.match(firstVisible.style.width, /200%/);
        assert.match(firstVisible.getAttribute("aria-label"), /Visits/);
        assert.ok(cells[2].querySelector(`.${classes.continuation}`));
        const week = [...root.querySelectorAll(`.${classes.buttons} button`)].find(button => button.textContent === "Week");
        week.click();
        await until(() => root.querySelector(`.${classes.hours} [data-entry]`));
        const timed = root.querySelector(`.${classes.hours} [data-entry]`);
        assert.equal(timed.textContent, "14:35 Review");
        assert.match(timed.getAttribute("aria-label"), /Appointments/);
        assert.ok(root.querySelector(`.${classes.legend}`).textContent.includes("Appointments"));
    } finally { report.remove(); }
});
