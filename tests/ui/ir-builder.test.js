import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { hydratedResult, reportState } from "./report-state-fixture.js";
import { reportControlNames } from "../../src/client/report/schema.js";

const window = new Window({ url: "https://host.example/report" });
Object.assign(globalThis, { window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot, customElements: window.customElements, requestAnimationFrame: fn => setTimeout(fn, 0) });
await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
    const end = Date.now() + 2500;
    while (!check() && Date.now() < end) await delay(5);
    assert.ok(check());
}
const json = (data, status = 200) => new Response(JSON.stringify(data), { headers: { "Content-Type": "application/json" }, status });
const columns = [{ name: "D", label: "Date", type: "date" }, { name: "TEXT", label: "Text", type: "text" }];
async function open(t, mode) {
    const state = reportState();
    const pending = [];
    const report = document.createElement("interactive-report");
    globalThis.fetch = async (path, options = {}) => {
        if (String(path).endsWith("/schema")) return json({ columns, defaultState: state, features: [...reportControlNames],
            limits: { defaultPageSize: 25 }, capabilities: { chartAggregateFunctions: {} }, visualizationPreview: mode });
        if (String(path).endsWith("/whoami")) return json({});
        if (String(path).endsWith("/default")) return json({ reportName: "orders", summary: null, state,
            result: hydratedResult(state, { columns, rows: [{ D: "2026-03-02", TEXT: "Example" }] }) });
        if (String(path).endsWith("/query")) return new Promise(resolve => pending.push({ resolve, signal: options.signal, doc: JSON.parse(options.body) }));
        return json([]);
    };
    report.setAttribute("api-base", "/api");
    report.setAttribute("report", "orders");
    document.body.append(report);
    t.after(() => report.remove());
    const root = report.shadowRoot;
    await until(() => root.querySelector("tbody tr"));
    const original = report.getReportDocument();
    root.querySelector('[data-mode="chart"]').click();
    const dialog = root.querySelector('[role="dialog"]');
    const label = name => [...dialog.querySelectorAll("label")].find(l => l.firstElementChild?.textContent === name)?.querySelector("select");
    const choose = async (name, value) => {
        const field = label(name);
        field.value = value; field.dispatchEvent(new window.Event("change", { bubbles: true }));
        await delay(0);
    };
    return { report, original, root, dialog, label, choose, pending };
}

test("auto preview debounces, honors cancellation and rewrites, aborts stale work, and never adopts", async t => {
    const { report, original, root, dialog, choose, pending } = await open(t, "auto");
    const lifecycle = [];
    report.addEventListener("ir-query-complete", event => lifecycle.push(event.detail));
    let cancelled = true;
    const hooks = [];
    report.addEventListener("ir-before-query", event => {
        assert.equal(event.detail.source, "preview"); assert.equal(event.cancelable, true);
        hooks.push(event.detail);
        if (cancelled) event.preventDefault();
        else event.detail.document = { ...event.detail.document, search: { text: "rewrite" } };
    });
    await choose("Label", "TEXT");
    await delay(140);
    await choose("Label", "D");
    await delay(185);
    assert.equal(hooks.length, 0);
    await until(() => hooks.length === 1);
    assert.equal(pending.length, 0);
    cancelled = false;
    await choose("Group dates by", "month");
    await until(() => pending.length === 1);
    const region = dialog.querySelector('section[aria-label="Preview"]');
    assert.equal(region.getAttribute("aria-busy"), "true");
    assert.equal(pending[0].doc.search.text, "rewrite");
    assert.equal(pending[0].signal, hooks[1].signal);
    await choose("Group dates by", "year");
    assert.equal(pending[0].signal.aborted, true);
    await until(() => pending.length === 2);
    pending[1].resolve(json(hydratedResult(pending[1].doc, { columns: [{ name: "D", type: "date" }, { name: "ir1", type: "number" }],
        rows: [{ D: "2024-01-01", ir1: 2 }, { D: "2026-01-01", ir1: 4 }] })));
    await until(() => region.querySelector("canvas"));
    assert.equal(region.querySelector("details"), null);
    await until(() => region.textContent.includes("3 points"));
    assert.match(region.querySelector("canvas").getAttribute("aria-label"), /3 data points/);
    pending[0].resolve(json({ code: "IR-1201", details: "stale failure" }, 400));
    await delay(15);
    assert.doesNotMatch(region.textContent, /stale failure/);
    assert.deepEqual(report.getReportDocument(), original);
    assert.equal(root.querySelector('.ir-tablewrap').hidden, false);
    assert.deepEqual(lifecycle, []);
    await choose("Group dates by", "day");
    await until(() => pending.length === 3);
    dialog.querySelector(".ir-dialog-x").click();
    assert.equal(pending[2].signal.aborted, true);
    pending[2].resolve(json({}));
});

test("the preview follows the visualization returned after a host rewrite", async t => {
    const { report, original, dialog, choose, pending } = await open(t, "manual");
    const rewritten = reportState({}, { kind: "calendar", start: "D", title: "TEXT", layout: "month" });
    rewritten.range = { from: "2026-03-01", to: "2026-04-05" };
    report.addEventListener("ir-before-query", event => { event.detail.document = rewritten; });
    await choose("Label", "D");
    const previewButton = [...dialog.querySelectorAll("button")].find(b => b.textContent === "Preview");
    previewButton.click();
    await until(() => pending.length === 1);
    assert.equal(pending[0].doc.activeTable, "calendar");
    pending[0].resolve(json(hydratedResult(pending[0].doc, { columns, rows: [{ D: "2026-03-02", TEXT: "Monday" }] })));
    const region = dialog.querySelector('section[aria-label="Preview"]');
    await until(() => region.querySelector('[role="grid"]'));
    assert.match(region.textContent, /Monday/);
    assert.doesNotMatch(region.textContent, /1 point/);
    assert.equal(region.querySelector("canvas"), null);
    assert.deepEqual(report.getReportDocument(), original);
});

test("manual previews mark matching fields and disconnect aborts the pending request", async t => {
    const { report, original, dialog, label, choose, pending } = await open(t, "manual");
    const manual = [...dialog.querySelectorAll("button")].find(b => b.textContent === "Preview");
    assert.equal(manual.disabled, true);
    await choose("Label", "D");
    await delay(450);
    assert.equal(pending.length, 0);
    manual.click();
    await until(() => pending.length === 1);
    const path = "tables.chart.composables[0]";
    pending[0].resolve(json({ code: "IR-1201", validation: { [path + ".label"]: ["Choose another label."],
        ["tables.unrelated.composables[0].values[0].col"]: ["Unrelated field."] } }, 400));
    await until(() => label("Label").getAttribute("aria-invalid") === "true");
    const message = report.shadowRoot.getElementById(label("Label").getAttribute("aria-describedby"));
    assert.equal(message.textContent, "Choose another label.");
    assert.equal(label("Column").hasAttribute("aria-invalid"), false);
    assert.deepEqual(report.getReportDocument(), original);
    await choose("Label", "TEXT");
    assert.equal(label("Label").hasAttribute("aria-invalid"), false);
    manual.click();
    await until(() => pending.length === 2);
    report.remove();
    assert.equal(pending[1].signal.aborted, true);
    pending[1].resolve(json({}));
});
