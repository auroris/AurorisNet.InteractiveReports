// The chart renderer is a separate bundle that the report imports the first time a chart is drawn. This file has a
// process of its own because the import is cached for the life of the module once it succeeds.

import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { reportState, settle } from "./report-state-fixture.js";
import { reportControlNames } from "../../src/client/report/schema.js";

const window = new Window({ url: "https://host.example/dashboard" });
Object.assign(globalThis, {
    window,
    document: window.document,
    getComputedStyle: window.getComputedStyle.bind(window),
    HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot,
    customElements: window.customElements,
    Node: window.Node,
    Option: function (text = "", value = "") {
        const option = window.document.createElement("option");
        option.text = text;
        option.value = value;
        return option;
    },
    requestAnimationFrame: callback => setTimeout(callback, 0),
});

// Dynamic imports resolve in Node's module loader, outside the element's fetch transport, so the bundle's address
// is redirected where the element builds it.
const chartImports = [];
let chartBundleMissing = true;
const NativeURL = globalThis.URL;
globalThis.URL = class extends NativeURL {
    constructor(input, base) {
        super(input, base);
        if (!this.pathname.endsWith("/ir-chart.js")) return;
        chartImports.push(this.pathname.split("/").pop());
        if (chartBundleMissing) this.pathname = this.pathname.replace(/ir-chart\.js$/, "ir-chart-not-deployed.js");
    }
};

const json = value => new Response(JSON.stringify(value), { headers: { "Content-Type": "application/json" } });
globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.endsWith("/schema")) {
        return json({
            defaultState: { page: { index: 1, size: 25 }, ...reportState() },
            limits: { defaultPageSize: 25, maxPageSize: 100, maxChartPoints: 1000 },
            columns: [{ name: "STATUS", label: "Status", type: "text" }],
            features: [...reportControlNames],
            capabilities: { aggregateFunctions: {}, expressionFunctions: [] },
        });
    }
    if (path.endsWith("/whoami")) return json({ identity: "test-user" });
    if (path.endsWith("/query")) {
        return json({
            document: JSON.parse(options.body),
            columns: [{ name: "STATUS", label: "Status", type: "text" }, { name: "ir1", label: "Count", type: "number" }],
            rows: [{ STATUS: "PENDING", ir1: 3 }, { STATUS: "SHIPPED", ir1: 5 }],
            page: { index: 1, size: 2 },
            totalRows: 2,
            aggregates: {},
            highlights: [],
            ignored: [],
        });
    }
    return json([]);
};

await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");

test("a chart bundle that cannot be loaded is reported, and the next drawing tries again", async t => {
    t.after(() => { globalThis.URL = NativeURL; });
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    report.initialDocument = reportState({}, { kind: "chart", type: "bar", label: "STATUS", values: [{ id: "ir1", fn: "count" }] });
    document.body.append(report);
    t.after(() => report.remove());
    const errorText = () => report.shadowRoot.querySelector(".ir-banner-error")?.textContent ?? "";
    const canvas = () => report.shadowRoot.querySelector("canvas.ir-chart-canvas");

    await settle(() => errorText());
    assert.equal(errorText(), "The charting module failed to load. Reload the page and try again.");
    assert.equal(Boolean(canvas()), false);
    assert.deepEqual(chartImports, ["ir-chart.js"]);

    // The bundle is reachable again: a failed import is not remembered, so the reader need not reload the page.
    chartBundleMissing = false;
    await report.submitReportDocument(report.getReportDocument());
    await settle(() => canvas());
    assert.equal(errorText(), "", "the accepted result clears the earlier failure");
    assert.deepEqual(chartImports, ["ir-chart.js", "ir-chart.js"]);
    assert.match(canvas().getAttribute("aria-label"), /^Bar chart of /);
});
