import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { reportControlNames } from "../../src/client/report/schema.js";
import { hydratedResult, reportState } from "./report-state-fixture.js";

test("a hydrated KPI element renders its named metric roles and formats without loading the chart module", async t => {
    const window = new Window({ url: "https://host.example/report" });
    Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
        ShadowRoot: window.ShadowRoot, customElements: window.customElements, requestAnimationFrame: fn => setTimeout(fn, 0) });
    const chartImports = [];
    // Dynamic imports resolve in Node's module loader, outside the element's fetch transport.
    const NativeURL = globalThis.URL;
    globalThis.URL = class extends NativeURL {
        constructor(input, base) {
            super(input, base);
            if (this.pathname.endsWith("/ir-chart.js")) chartImports.push(this.href);
        }
    };
    t.after(() => { globalThis.URL = NativeURL; });
    await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");

    const definitionColumns = [{ name: "AMOUNT", label: "Amount", type: "number" }];
    const state = reportState({}, { kind: "chart", type: "kpi", values: [
        { id: "ir3", fn: "sum", col: "AMOUNT" }, { id: "ir7", fn: "count" }, { id: "ir8", col: "AMOUNT", fn: "max" },
    ] }, { labels: { ir3: "Revenue" }, formats: { ir3: { mask: "0.00" } } });
    const result = hydratedResult(state, {
        columns: ["ir8", "ir7", "ir3"].map(name => ({ name, label: name, type: "number" })),
        rows: [{ ir3: "123.4", ir7: 0, ir8: null }],
    });
    const json = value => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
    globalThis.fetch = async (url, options = {}) => {
        if (String(url).endsWith("/schema")) return json({ columns: definitionColumns, defaultState: state,
            features: [...reportControlNames], limits: { defaultPageSize: 25 }, visualizationPreview: "manual" });
        if (String(url).endsWith("/default")) return json({ reportName: "orders", summary: null, state, result });
        if (String(url).endsWith("/query")) return json({ ...result, document: JSON.parse(options.body), rows: [], totalRows: 0 });
        if (String(url).endsWith("/whoami")) return json({});
        return json([]);
    };
    const report = document.createElement("interactive-report");
    report.setAttribute("api-base", "/api");
    report.setAttribute("report", "orders");
    document.body.append(report);
    t.after(() => report.remove());
    const root = report.shadowRoot;
    for (let i = 0; i < 200 && !root.querySelector("dl dd"); i++) await new Promise(resolve => setTimeout(resolve, 5));
    const tiles = [...root.querySelectorAll("dl > div")];
    assert.equal(tiles.length, 3);
    assert.deepEqual(tiles.map(tile => tile.querySelector("dd").textContent), ["123.40", "0", ""]);
    assert.equal(tiles[0].querySelector("dt").textContent, "Revenue");
    assert.equal(tiles[1].querySelector("dt").textContent, "Count");
    assert.equal(root.querySelector("canvas"), null);
    const filtered = report.getReportDocument();
    filtered.tables.chart.composables.push({ kind: "filter", filters: [{ expr: "ir7 > 10" }] });
    await report.submitReportDocument(filtered);
    assert.equal(root.querySelector("dl"), null);
    assert.match(root.textContent, /No data found/);
    assert.deepEqual(chartImports, []);
});
