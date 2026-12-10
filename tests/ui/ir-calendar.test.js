import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { modeOf, resolveView, serializeReportState } from "../../src/client/report/state.js";
import { reportControlNames } from "../../src/client/report/schema.js";
import { addDays, localDay, movePeriod } from "../../src/client/report/calendar/layout.js";

const window = new Window({ url: "https://host.example/" });
Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot, customElements: window.customElements, Node: window.Node,
    Option: window.Option, requestAnimationFrame: callback => setTimeout(callback, 0) });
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
const json = value => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
function result(doc) {
    const date = doc.range?.from || "2026-01-01";
    return { document: doc, columns, availableColumns: columns, rows: [{ DATE: date, TITLE: "First event" }],
        totalRows: 3, page: { index: 1, size: 1 }, aggregates: {}, highlights: [], ignored: [] };
}
globalThis.fetch = async (url, options = {}) => {
    const path = new URL(url, window.location).pathname;
    if (path.endsWith("/query")) {
        const doc = JSON.parse(options.body);
        requests.push(doc);
        return json(result(doc));
    }
    if (path.endsWith("/schema")) return json({ columns, defaultState: seed, features: reportControlNames, limits: { defaultPageSize: 10 },
        capabilities: { aggregateFunctions: {}, chartAggregateFunctions: {}, expressionFunctions: [] } });
    if (path.endsWith("/whoami")) return json({ identity: "tester" });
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
