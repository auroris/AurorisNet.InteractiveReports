import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { hydratedResult, reportState } from "./report-state-fixture.js";

const window = new Window({ url: "https://host.example/reports" });
Object.assign(globalThis, { window, document: window.document, Node: window.Node,
    HTMLElement: window.HTMLElement, ShadowRoot: window.ShadowRoot, customElements: window.customElements });
await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");

const pageSize = 1000;
const columns = [
    { name: "ID", label: "Order", type: "number" },
    { name: "CUSTOMER", label: "Customer", type: "text" },
    { name: "STATUS", label: "Status", type: "text" },
    { name: "AMOUNT", label: "Amount", type: "number" },
];

function pageResult(index) {
    const state = { ...reportState(), page: { index, size: pageSize } };
    const rows = Array.from({ length: pageSize }, (_, i) => {
        const id = (index - 1) * pageSize + i + 1;
        return { ID: id, CUSTOMER: "Customer " + id, STATUS: id % 2 ? "Open" : "Shipped", AMOUNT: id / 2 + 0.25 };
    });
    return hydratedResult(state, { columns, rows, totalRows: 2 * pageSize, elapsedMs: 1 });
}

function assertPage(report, result) {
    const table = report.shadowRoot.querySelector("table");
    assert.deepEqual([...table.querySelectorAll("thead th")].map(c => c.textContent), columns.map(c => c.label));
    const rows = table.querySelectorAll("tbody tr");
    assert.equal(rows.length, pageSize);
    const money = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    for (const i of [0, 499, 999]) {
        const { ID, CUSTOMER, STATUS, AMOUNT } = result.rows[i];
        assert.deepEqual([...rows[i].querySelectorAll("td")].map(cell => cell.textContent), [String(ID), CUSTOMER, STATUS, money.format(AMOUNT)]);
    }
}

// Compare medians from seven consecutive standalone runs after npm run build:client.
// Each run uses a fresh Node process and measures the public action through ir-query-complete.
// Pre-migration (026c3be, Node 26.13.0, Windows): 194.8 ms initial, 272.6 ms next page.
// The Preact grid on the same machine measured 134.1 ms initial and 57.5 ms next page.
test("the grid renders 1,000 mixed rows on initial load and on the next page", { timeout: 60_000 }, async t => {
    const first = pageResult(1), second = pageResult(2);
    const bodies = {
        whoami: JSON.stringify({ identity: "test-user" }),
        orders: "[]",
        schema: JSON.stringify({ columns, defaultState: first.document, limits: { defaultPageSize: pageSize, maxPageSize: pageSize },
            features: ["pagination"], capabilities: { aggregateFunctions: {}, expressionFunctions: [] } }),
        default: JSON.stringify({ reportName: "orders", summary: null, result: first }),
        query: JSON.stringify(second),
    };
    let requestedPage;
    t.mock.method(globalThis, "fetch", async (url, options) => {
        const endpoint = new URL(url, window.location.href).pathname.split("/").at(-1);
        if (endpoint === "query") requestedPage = JSON.parse(options.body).page;
        return new Response(bodies[endpoint], { status: Object.hasOwn(bodies, endpoint) ? 200 : 404,
            headers: { "Content-Type": "application/json" } });
    });

    const report = document.createElement("interactive-report");
    report.setAttribute("api-base", "/bench");
    report.setAttribute("report", "orders");
    report.setAttribute("lang", "en");
    t.after(() => report.remove());
    const completed = () => new Promise(resolve =>
        report.addEventListener("ir-query-complete", () => resolve(performance.now()), { once: true }));

    const mounted = completed();
    const mountStart = performance.now();
    document.body.append(report);
    const mountMs = (await mounted) - mountStart;
    assertPage(report, first);

    const next = report.shadowRoot.querySelector('button[aria-label="Next page"]');
    assert.equal(next.disabled, false);
    const updated = completed();
    const updateStart = performance.now();
    next.click();
    const updateMs = (await updated) - updateStart;
    assert.deepEqual(requestedPage, { index: 2, size: pageSize });
    assertPage(report, second);
    t.diagnostic(`1,000 rows × 4 columns; initial ${mountMs.toFixed(1)} ms, next page ${updateMs.toFixed(1)} ms`);
});
