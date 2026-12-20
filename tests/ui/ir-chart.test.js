import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { hydratedResult, reportState } from "./report-state-fixture.js";
import { reportControlNames } from "../../src/client/report/schema.js";
import { translate } from "../../src/client/core/localization.js";
import { openViewDialog } from "../../src/client/report/dialogs/view.js";
import { draftFrom, ready, shapeFrom, switchType, writeView } from "../../src/client/report/builder/draft.js";
import { renderChartView } from "../../src/client/report/render/chart-view.js";

const window = new Window({ url: "https://host.example/dashboard" });
function Option(text = "", value = "", defaultSelected = false, selected = false) {
    const option = window.document.createElement("option");
    option.text = text;
    option.value = value;
    option.defaultSelected = defaultSelected;
    option.selected = selected;
    return option;
}
Object.assign(globalThis, {
    window,
    document: window.document,
    getComputedStyle: window.getComputedStyle.bind(window),
    HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot,
    customElements: window.customElements,
    Option,
    Node: window.Node,
    requestAnimationFrame: callback => setTimeout(callback, 0),
});

const requests = [];
const json = value => new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
});

const chartStageOf = state =>
    Object.values(state.tables ?? {})
        .flatMap(table => table.composables ?? [])
        .find(composable => composable.kind === "chart") ?? null;

const defaultDocument = {
    page: { index: 1, size: 25 },
    ...reportState(),
};
// Set by a test whose chart query should find nothing.
let emptyRows = false;
const resultFor = state => {
    if (chartStageOf(state)) {
        const rows = emptyRows ? [] : [
            { STATUS: "PENDING", ir1: 3 },
            { STATUS: "SHIPPED", ir1: 5 },
            { STATUS: null, ir1: 2 },
        ];
        return {
            document: state,
            columns: [
                { name: "STATUS", label: "Status", type: "text" },
                { name: "ir1", label: "Count", type: "number" },
            ],
            rows,
            page: { index: 1, size: 3 },
            totalRows: rows.length,
            aggregates: {},
            highlights: [],
            ignored: [],
        };
    }
    return {
        document: state,
        columns: [
            { name: "STATUS", label: "Status", type: "text" },
            { name: "AMOUNT", label: "Amount", type: "number" },
        ],
        rows: [{ STATUS: "PENDING", AMOUNT: 100 }],
        page: { index: 1, size: 25 },
        totalRows: 1,
        aggregates: {},
        highlights: [],
        ignored: [],
    };
};

globalThis.fetch = async (url, options = {}) => {
    const request = { url: String(url), method: options.method ?? "GET", body: options.body ?? null };
    requests.push(request);
    if (request.url.endsWith("/schema")) {
        return json({
            defaultState: defaultDocument,
            limits: { defaultPageSize: 25, maxPageSize: 100, maxRows: 1000, maxChartPoints: 1000 },
            columns: [
                { name: "STATUS", label: "Status", type: "text" },
                { name: "AMOUNT", label: "Amount", type: "number" },
            ],
            features: [...reportControlNames],
            capabilities: {
                aggregateFunctions: {},
                expressionFunctions: [],
                chartAggregateFunctions: {
                    text: ["count", "countDistinct"],
                    number: ["count", "sum", "avg", "min", "max", "countDistinct"],
                },
            },
        });
    }
    if (request.url.endsWith("/whoami")) return json({ identity: "test-user" });
    const family = /^\/api\/([^/?]+)$/.exec(request.url)?.[1];
    if (request.method === "GET" && family) {
        return json([{ id: 1, reportName: family, title: "Default", isDefault: true, isGlobal: true }]);
    }
    const document = /^\/api\/([^/?]+)\/(\d+|default)$/.exec(request.url);
    if (request.method === "GET" && document) {
        return json({
            summary: { id: document[2] === "default" ? 1 : Number(document[2]), reportName: document[1], title: "Default", isDefault: true, isGlobal: true },
            result: resultFor(hydratedResult(defaultDocument).document),
        });
    }
    if (request.url.endsWith("/query")) return json(resultFor(JSON.parse(options.body)));
    return new Response(null, { status: 404 });
};

await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");

const tick = () => new Promise(resolve => setTimeout(resolve, 2));
async function until(predicate, what) {
    for (let attempt = 0; attempt < 500 && !predicate(); attempt++) await tick();
    assert.ok(predicate(), `timed out waiting for ${what}`);
}

const field = (dialog, text) => [...dialog.querySelectorAll("label")].find(f => f.firstElementChild?.textContent === text);
async function chooseField(dialog, label, value) {
    const control = field(dialog, label).querySelector("select");
    control.value = value;
    control.dispatchEvent(new window.Event("change", { bubbles: true }));
    await tick();
}
async function chooseType(dialog, name) {
    [...dialog.querySelectorAll('[role="radio"]')].find(button => button.textContent === name).click();
    await tick();
}

test("removing a chart releases every resize observer after overlapping presentation updates", async t => {
    const observed = new Set();
    const previousResize = globalThis.ResizeObserver, previousMutation = globalThis.MutationObserver;
    globalThis.ResizeObserver = class {
        observe() { observed.add(this); }
        disconnect() { observed.delete(this); }
    };
    globalThis.MutationObserver = window.MutationObserver;
    t.after(() => { globalThis.ResizeObserver = previousResize; globalThis.MutationObserver = previousMutation; });
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", function () {
        return new Proxy({ canvas: this, measureText: () => ({ width: 10 }) }, {
            get: (target, key) => key in target ? target[key] : () => {},
        });
    });
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    report.initialDocument = reportState({}, { kind: "chart", type: "bar", label: "STATUS", values: [{ id: "ir1", fn: "count" }] });
    document.body.append(report);
    t.after(() => report.remove());
    await until(() => observed.size > 0, "chart observation");
    report.setAttribute("report-title", "First title");
    report.setAttribute("report-title", "Second title");
    await tick();
    report.remove();
    assert.equal(observed.size, 0);
});

test("a theme change redraws the chart on a new canvas and releases the one it replaces", async t => {
    const observed = new Set();
    const previousResize = globalThis.ResizeObserver, previousMutation = globalThis.MutationObserver;
    globalThis.ResizeObserver = class {
        observe() { observed.add(this); }
        disconnect() { observed.delete(this); }
    };
    globalThis.MutationObserver = window.MutationObserver;
    t.after(() => { globalThis.ResizeObserver = previousResize; globalThis.MutationObserver = previousMutation; });
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", function () {
        return new Proxy({ canvas: this, measureText: () => ({ width: 10 }) }, {
            get: (target, key) => key in target ? target[key] : () => {},
        });
    });
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    report.initialDocument = reportState({}, { kind: "chart", type: "bar", label: "STATUS", values: [{ id: "ir1", fn: "count" }] });
    document.body.append(report);
    t.after(() => report.remove());
    await until(() => observed.size > 0, "chart observation");
    const live = observed.size;
    const canvas = () => report.shadowRoot.querySelector("canvas.ir-chart-canvas");
    const sent = requests.length;

    // Chart colours are read from the theme tokens when the chart is drawn, so each change draws again.
    for (const theme of ["dark", "light", null]) {
        const before = canvas();
        report.theme = theme;
        assert.equal(Boolean(canvas()) && canvas() !== before, true, `theme ${theme} draws a new canvas`);
        assert.equal(observed.size, live, `theme ${theme} leaves no chart behind`);
    }
    assert.equal(requests.length, sent, "a theme change needs no query");
    report.remove();
    assert.equal(observed.size, 0);
});

test("a theme set on an ancestor or by the system redraws the chart, and nothing watches after removal", async t => {
    // Chart.js observes each canvas it draws on once, which counts the drawings.
    let drawings = 0;
    const previousResize = globalThis.ResizeObserver, previousMutation = globalThis.MutationObserver;
    globalThis.ResizeObserver = class { observe() { drawings++; } disconnect() {} };
    globalThis.MutationObserver = window.MutationObserver;
    t.after(() => { globalThis.ResizeObserver = previousResize; globalThis.MutationObserver = previousMutation; });
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", function () {
        return new Proxy({ canvas: this, measureText: () => ({ width: 10 }) }, {
            get: (target, key) => key in target ? target[key] : () => {},
        });
    });
    // Counts the element's own observers apart from the ones Chart.js keeps on its canvas.
    const watching = new Set();
    const Observer = window.MutationObserver;
    window.MutationObserver = class extends Observer {
        observe(target, options) {
            if (options.attributeFilter?.includes("data-theme")) watching.add(this);
            return super.observe(target, options);
        }
        disconnect() { watching.delete(this); return super.disconnect(); }
    };
    t.after(() => { window.MutationObserver = Observer; });
    // The system colour scheme, as one media query the test can flip.
    const scheme = new window.EventTarget();
    const listening = new Set();
    scheme.addEventListener = (type, listener) => { if (type === "change") listening.add(listener); };
    scheme.removeEventListener = (type, listener) => { if (type === "change") listening.delete(listener); };
    const matchMedia = window.matchMedia.bind(window);
    t.mock.method(window, "matchMedia", query => query === "(prefers-color-scheme: dark)" ? scheme : matchMedia(query));

    const page = document.createElement("main"), section = document.createElement("section");
    page.append(section);
    document.body.append(page);
    t.after(() => page.remove());
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    report.initialDocument = reportState({}, { kind: "chart", type: "bar", label: "STATUS", values: [{ id: "ir1", fn: "count" }] });
    section.append(report);
    const canvas = () => report.shadowRoot.querySelector("canvas.ir-chart-canvas");
    await until(() => canvas() && listening.size === 1, "the drawn chart");
    assert.equal(watching.size, 1, "one observer covers the element and its ancestors");
    const sent = requests.length;

    // An observer reports after the script that made the change, so each step waits one task.
    const redrawnBy = async change => {
        const before = canvas();
        change();
        await new Promise(resolve => setTimeout(resolve, 0));
        return canvas() !== before;
    };
    const markers = [
        ["an ancestor's data-theme", () => page.setAttribute("data-theme", "dark")],
        ["its new value", () => page.setAttribute("data-theme", "light")],
        ["its removal", () => page.removeAttribute("data-theme")],
        ["Bootstrap's data-bs-theme", () => section.setAttribute("data-bs-theme", "dark")],
        ["an ancestor's theme attribute", () => section.setAttribute("theme", "dark")],
        ["the dark class on the page", () => document.documentElement.classList.add("dark")],
        ["the class taken away", () => document.documentElement.classList.remove("dark")],
        ["the element's own data-theme", () => report.setAttribute("data-theme", "dark")],
        ["the system colour scheme", () => listening.forEach(listener => listener({ matches: true }))],
    ];
    for (const [name, change] of markers)
        assert.equal(await redrawnBy(change), true, `${name} redraws the chart`);

    const unrelated = [
        ["an unrelated class", () => page.classList.add("modal-open")],
        ["the same value written again", () => section.setAttribute("data-bs-theme", "dark")],
        ["another attribute", () => page.setAttribute("data-density", "compact")],
    ];
    for (const [name, change] of unrelated)
        assert.equal(await redrawnBy(change), false, `${name} leaves the chart alone`);

    // A page that marks itself and the element in one step, as the Workbench does, gets one drawing.
    const drawn = drawings;
    assert.equal(await redrawnBy(() => { page.setAttribute("data-theme", "light"); report.theme = "light"; }), true);
    assert.equal(drawings, drawn + 1);

    // The data table a reader opened stays open across a redraw.
    report.shadowRoot.querySelector("details.ir-chart-data").open = true;
    assert.equal(await redrawnBy(() => page.setAttribute("data-theme", "dark")), true);
    assert.equal(report.shadowRoot.querySelector("details.ir-chart-data").open, true);
    assert.equal(requests.length, sent, "a theme change needs no query");

    report.remove();
    assert.equal(watching.size, 0, "the observer is disconnected with the element");
    assert.equal(listening.size, 0, "the colour-scheme listener is removed with the element");
});

test("an empty chart or KPI view shows the host's empty message and repaints it without a query", async t => {
    emptyRows = true;
    t.after(() => { emptyRows = false; });
    const shapes = {
        chart: { kind: "chart", type: "bar", label: "STATUS", values: [{ id: "ir1", fn: "count" }] },
        "KPI view": { kind: "chart", type: "kpi", values: [{ id: "ir1", fn: "count" }] },
    };
    for (const [name, shape] of Object.entries(shapes)) {
        const report = document.createElement("interactive-report");
        report.setAttribute("report", "orders");
        report.setAttribute("api-base", "/api");
        report.setAttribute("empty-message", "No orders match.");
        report.initialDocument = reportState({}, shape);
        document.body.append(report);
        t.after(() => report.remove());
        const shown = () => report.shadowRoot.querySelector(".ir-chart-empty")?.textContent;
        await until(() => shown() === "No orders match.", `the host's message in an empty ${name}`);
        assert.equal(report.shadowRoot.querySelector("canvas"), null);
        const sent = requests.length;

        report.emptyMessage = "Nothing to show";
        await until(() => shown() === "Nothing to show", `the changed message in an empty ${name}`);
        report.emptyMessage = null;
        await until(() => shown() === "No data found.", `the stock message in an empty ${name}`);
        assert.equal(requests.length, sent, "the message repaints without a query");
        report.remove();
    }
});

test("chart view renders behind the dialog with an accessible data table, and grid returns intact", async () => {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    document.body.append(report);
    await until(() => report.shadowRoot.querySelector("tbody tr"), "the hydrated initial grid");

    const root = report.shadowRoot;
    const gridTable = root.querySelector("[part~=table]");
    assert.ok(root.querySelector('button[data-mode="chart"]'), "the toolbar should offer a Chart view");

    // Open the chart dialog from the Actions menu.
    root.querySelector("[part~=toolbar] > button[aria-haspopup=menu]").click();
    [...root.querySelectorAll(".ir-menu-item")]
        .find(item => item.textContent.includes("Chart"))
        .click();
    const dialog = root.querySelector(".ir-dialog");
    assert.ok(dialog, "the chart dialog should open");

    // Pie of row counts by Status. Value stays "— Row Count —", locking fn=count.
    await chooseType(dialog, "Pie");
    await chooseField(dialog, "Label", "STATUS");
    [...dialog.querySelectorAll("button")].find(b => b.textContent === "Apply").click();

    await until(() => {
        const body = requests.at(-1)?.body;
        return body && chartStageOf(JSON.parse(body)) && !root.querySelector(".ir-dialog");
    }, "the chart query to apply");
    const sent = JSON.parse(requests.at(-1).body);
    assert.deepEqual(
        chartStageOf(sent),
        { kind: "chart", type: "pie", label: "STATUS", values: [{ id: "ir1", fn: "count" }], sort: { by: "label", dir: "asc" } });
    assert.equal(Object.keys(sent.tables).length, 2, "the chart is a derived named table");

    // The chart region replaces the grid: canvas described for AT + the data table.
    await until(() => root.querySelector(".ir-chart-canvas"), "the chart region to render");
    const canvas = root.querySelector(".ir-chart-canvas");
    assert.equal(canvas.getAttribute("role"), "img");
    assert.match(canvas.getAttribute("aria-label"), /Pie chart of Count by Status/);
    assert.equal(root.querySelector(".ir-tablewrap:not(.ir-chart-data .ir-tablewrap)").hidden, true);

    assert.equal(gridTable.childElementCount, 0, "switching to the chart releases the grid tree");
    const dataTable = root.querySelector(".ir-chart-table");
    assert.ok(dataTable, "the View chart data table should exist");
    assert.deepEqual(
        [...dataTable.querySelectorAll("th")].map(th => th.textContent),
        ["Status", "Count"]);
    const cells = [...dataTable.querySelectorAll("tbody tr")].map(tr => [...tr.children].map(td => td.textContent));
    assert.deepEqual(cells, [["PENDING", "3"], ["SHIPPED", "5"], ["(blank)", "2"]]);

    const chip = [...root.querySelectorAll(".ir-chip")].find(c => c.dataset.kind === "view");
    assert.ok(chip?.textContent.includes("Count by Status"), "the chart chip should describe the chart");
    assert.match(root.querySelector(".ir-pager").textContent, /points/);

    // Back to grid: the chart region empties and the table returns. The chart
    // table remains configured instead of being discarded.
    root.querySelector('button[data-mode="grid"]').click();
    await until(() => {
        const body = JSON.parse(requests.at(-1).body);
        return body.activeTable === "base";
    }, "the grid query");
    assert.ok(chartStageOf(JSON.parse(requests.at(-1).body)), "the chart table remains in the document");
    await until(() => root.querySelector(".ir-chartwrap").hidden, "the chart region to hide");
    assert.equal(root.querySelector(".ir-chartwrap").children.length, 0, "chart content should be disposed");
    assert.equal(root.querySelector("[part~=table]"), gridTable);
    assert.ok(gridTable.querySelector("tbody tr"), "grid rows should render again");

    // Reopening the saved chart restores its gallery selection and fields.
    root.querySelector('button[data-mode="chart"]').click();
    const reopened = root.querySelector(".ir-dialog");
    assert.equal(reopened.querySelector('[role="radio"][aria-checked="true"]').textContent, "Pie");
    reopened.querySelector(".ir-btn-primary").click();
    await until(() => !root.querySelector(".ir-dialog") && JSON.parse(requests.at(-1).body).activeTable === "chart", "the remembered chart query");

    report.remove();
});


test("reapplying a case-varied saved metric keeps its identity and output settings", async t => {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "orders");
    report.setAttribute("api-base", "/api");
    const terminal = { labels: { ir1: "Revenue" }, formats: { ir1: { mask: "0.00" } },
        sorts: [{ col: "ir1", dir: "desc" }] };
    report.initialDocument = reportState({}, { kind: "chart", type: "bar", label: "status",
        values: [{ id: "ir1", col: "amount", fn: "Sum" }] }, terminal);
    document.body.append(report);
    t.after(() => report.remove());
    const root = report.shadowRoot;
    await until(() => root.querySelector(".ir-chart-canvas"), "the saved chart");
    root.querySelector("[part~=toolbar] > button[aria-haspopup=menu]").click();
    [...root.querySelectorAll(".ir-menu-item")].find(item => item.textContent.includes("Chart")).click();
    const dialog = root.querySelector(".ir-dialog");
    assert.equal(field(dialog, "Label").querySelector("select").value, "STATUS");
    assert.equal(field(dialog, "Function").querySelector("select").value, "sum");
    assert.equal(field(dialog, "Column").querySelector("select").value, "AMOUNT");
    const priorRequests = requests.length;
    [...dialog.querySelectorAll("button")].find(b => b.textContent === "Apply").click();
    await until(() => requests.slice(priorRequests).some(r => r.url.endsWith("/query")), "the edited chart query");
    const doc = JSON.parse(requests.slice(priorRequests).find(r => r.url.endsWith("/query")).body);
    assert.deepEqual(chartStageOf(doc).values, [{ id: "ir1", col: "AMOUNT", fn: "sum" }]);
    for (const [field, value] of Object.entries(terminal))
        assert.deepEqual(doc.tables.chart.composables.find(c => c[field])[field], value);
});

test("the chart editor restores and submits only the date and orientation fields for the selected type", async t => {
    const w = document.body.appendChild(document.createElement("div"));
    w.attachShadow({ mode: "open" });
    const opener = w.shadowRoot.appendChild(document.createElement("button"));
    t.after(() => w.remove());
    const columns = [{ name: "START", label: "Start", type: "date" }, { name: "TITLE", label: "Title", type: "text" }];
    w.schema = { columns, capabilities: {}, features: ["chart", "calendar"], visualizationPreview: "manual" };
    w.doc = reportState({}, { kind: "chart", type: "bar", label: "START",
        values: [{ id: "ir1", fn: "count" }], bucket: "week", weekStart: "sunday" });
    w.doc.tables.base.schema = columns;
    w.apply = edit => edit(w.doc);
    w.t = (key, values) => translate("en", key, values);
    const open = () => {
        opener.focus();
        openViewDialog(w, "chart");
        return w.shadowRoot.querySelector(".ir-dialog");
    };
    const apply = async dialog => {
        dialog.querySelector(".ir-btn-primary").click();
        await until(() => !dialog.isConnected, "the field changes to apply");
        return chartStageOf(w.doc);
    };
    let dialog = open();
    assert.equal(field(dialog, "Group dates by").querySelector("select").value, "week");
    assert.equal(field(dialog, "Week starts on").querySelector("select").value, "sunday");
    assert.deepEqual([...field(dialog, "Group dates by").querySelectorAll("option")].map(o => o.text),
        ["None", "Day", "Week", "Month", "Quarter", "Year"]);
    await chooseType(dialog, "Line");
    assert.equal(field(dialog, "Orientation"), undefined);
    const title = field(dialog, "Label Axis Title").querySelector("input");
    title.value = "When";
    title.dispatchEvent(new window.Event("input", { bubbles: true }));
    await tick();
    const line = await apply(dialog);
    assert.equal(line.orientation, undefined);
    assert.equal(line.labelAxisTitle, "When");
    assert.equal(line.weekStart, "sunday");
    dialog = open();
    await chooseType(dialog, "Area");
    await chooseField(dialog, "Group dates by", "quarter");
    assert.equal(field(dialog, "Week starts on"), undefined);
    const area = await apply(dialog);
    assert.equal(area.orientation, undefined);
    assert.equal(area.labelAxisTitle, "When");
    assert.equal(area.bucket, "quarter");
    assert.equal(area.weekStart, undefined);
    dialog = open();
    await chooseType(dialog, "Column");
    assert.equal(field(dialog, "Orientation").hidden, false);
    await chooseField(dialog, "Orientation", "bar");
    await chooseField(dialog, "Group dates by", "week");
    assert.equal(field(dialog, "Week starts on").querySelector("select").value, "monday");
    await chooseField(dialog, "Label", "TITLE");
    assert.equal(field(dialog, "Week starts on"), undefined);
    assert.equal(field(dialog, "Group dates by"), undefined);
    const bar = await apply(dialog);
    assert.equal(bar.bucket, undefined);
    assert.equal(bar.weekStart, undefined);
    assert.equal(bar.orientation, "horizontal");
    dialog = open();
    await chooseType(dialog, "Pie");
    await chooseField(dialog, "Label", "START");
    const pie = await apply(dialog);
    assert.equal(pie.bucket, undefined);
    assert.equal(pie.orientation, undefined);
    assert.equal(pie.labelAxisTitle, undefined);
});

test("the chart canvas and data table share bucket labels, scalar masks and bounded gaps in effective order", t => {
    const canvas = window.HTMLCanvasElement.prototype;
    const oldContext = canvas.getContext;
    canvas.getContext = () => ({});
    t.after(() => { canvas.getContext = oldContext; });
    const container = document.createElement("div");
    const chart = { kind: "chart", type: "line", label: "START", bucket: "month", values: [{ id: "ir1", col: "AMOUNT", fn: "sum" }] };
    const w = { schema: { limits: { maxChartPoints: 3 } },
        doc: reportState({}, chart, { formats: { ir1: { mask: "0.00" } } }),
        lastResult: {
            columns: [{ name: "ir1", type: "number" }, { name: "START", type: "date" }],
            rows: [{ START: "2025-12-01T00:00:00", ir1: "9007199254740993.25" }, { START: "2026-02-01", ir1: 9 }],
        } };
    const render = () => {
        const data = renderChartView(w, container, { renderChart: (_, dataset) => dataset });
        const cells = [...container.querySelectorAll("tbody tr")].map(r => [...r.children].map(td => td.textContent));
        assert.deepEqual(cells, data.labels.map((label, i) => [label, data.datasets[0].displayValues[i] ?? ""]));
        return data;
    };
    let data = render();
    assert.deepEqual(data.labels, ["Dec 2025", "Jan 2026", "Feb 2026"]);
    assert.deepEqual(data.datasets[0].displayValues, ["9007199254740993.25", "0.00", "9.00"]);
    assert.equal(data.datasets[0].values[1], 0);
    assert.match(container.querySelector("canvas").getAttribute("aria-label"), /3 data points/);
    const nodes = w.doc.tables.chart.composables;
    nodes.find(n => n.kind === "formats").formats.START = { mask: "yyyy-mm-dd" };
    chart.values[0].fn = "avg";
    chart.sort = { by: "value", dir: "asc" };
    assert.deepEqual(render().labels, ["2025-12-01", "2026-02-01"]);
    assert.equal(container.querySelector("p"), null);
    nodes.push({ kind: "sort", sorts: [{ col: "MISSING" }, { col: "start", dir: "desc" }] });
    w.lastResult.rows.reverse();
    data = render();
    assert.deepEqual(data.labels, ["2026-02-01", "2026-01-01", "2025-12-01"]);
    assert.equal(data.datasets[0].values[1], null);
    assert.equal(data.datasets[0].displayValues[1], null);
    w.schema.limits.maxChartPoints = 2;
    assert.equal(render().labels.length, 2);
    assert.match(container.querySelector("p").textContent, /limit of 2 points/);
    nodes.push({ kind: " break ", breaks: ["ir1"] });
    assert.equal(render().labels.length, 2);
    assert.equal(container.querySelector("p"), null);
    nodes.pop();
    nodes.pop();
    chart.sort = { by: "label" };
    nodes.push({ kind: " sort ", sorts: [{ col: "ir1" }] });
    assert.equal(render().labels.length, 2);
    assert.equal(container.querySelector("p"), null);
});

test("masked buckets retain early years, skipped civil days and the report's wall-clock time", t => {
    const previous = process.env.TZ;
    process.env.TZ = "Pacific/Apia";
    t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
    assert.equal(new Date(2011, 11, 30).getDate(), 31);
    const w = { doc: reportState({}, { kind: "chart", type: "line", label: "START", bucket: "day",
        values: [{ id: "ir1", fn: "count" }] }, { formats: { START: { mask: "yyyy-mm-dd hh:mm:ss dddd" } } }),
        lastResult: { columns: [{ name: "START", type: "date" }, { name: "ir1", type: "number" }] } };
    const container = document.createElement("div");
    const labels = dates => {
        w.lastResult.rows = dates.map(START => ({ START, ir1: 1 }));
        renderChartView(w, container, { renderChart: () => null });
        return [...container.querySelectorAll("tbody tr td:first-child")].map(cell => cell.textContent);
    };
    assert.deepEqual(labels(["0099-01-01"]), ["0099-01-01 00:00:00 Thursday"]);
    assert.deepEqual(labels(["2011-12-29T15:43:17-10:00", "2011-12-31"]), [
        "2011-12-29 15:43:17 Thursday", "2011-12-30 00:00:00 Friday", "2011-12-31 00:00:00 Saturday",
    ]);
});

test("series matrices retain typed label and series identity, input label order, and palette slots across subset filters", t => {
    const canvas = window.HTMLCanvasElement.prototype;
    t.mock.method(canvas, "getContext", () => ({}));
    const container = document.createElement("div");
    const chart = { kind: "chart", type: "line", label: "L", series: "S", values: [{ id: "ir4", fn: "sum", col: "N" }] };
    const w = { doc: reportState({}, chart, { formats: { S: { mask: "0" }, L: { mask: "0" }, ir4: { mask: "0.00" } },
        sorts: [{ col: "ir4", dir: "desc" }] }), schema: { limits: { maxChartSeries: 3 } },
        lastResult: { columns: [{ name: "ir4", type: "number" }, { name: "s", type: "number" }, { name: "l", type: "number" }],
            rows: [{ l: 2.2, s: 10.2, ir4: "9007199254740993.25" }, { l: 2.1, s: -1, ir4: 7 },
                { l: "2.100", s: "10.10", ir4: 6 }, { l: "2.20", s: 10.1, ir4: 5 }, { l: 2.1, s: "10.20", ir4: null }] } };
    const render = () => renderChartView(w, container, { renderChart: (_, spec) => spec });
    let data = render();
    const cells = selector => [...container.querySelectorAll(selector)].map(tr => [...tr.children].map(td => td.textContent));
    assert.deepEqual(cells("thead tr"), [["l", "-1", "10", "10"]]);
    assert.deepEqual(cells("tbody tr"), [["2", "", "5.00", "9007199254740993.25"], ["2", "7.00", "6.00", ""]]);
    assert.deepEqual(data.datasets.map(d => d.slot), [0, 1, 2]);
    assert.match(container.querySelector("canvas").getAttribute("aria-label"), /L and S.*5 data points/);
    w.lastResult.rows = w.lastResult.rows.filter(row => row.s > 0).reverse();
    data = render();
    assert.deepEqual(data.datasets.map(d => [d.label, d.slot]), [["10", 1], ["10", 2]]);
    assert.deepEqual(data.datasets.map(d => d.displayValues), [["6.00", "5.00"], [null, "9007199254740993.25"]]);
    w.lastResult.rows.push({ l: 2.1, s: 25, ir4: 3 });
    assert.deepEqual(render().datasets.map(d => d.slot), [1, 2, 0]);
    w.lastResult.rows = [
        { l: "9007199254740992", s: "9007199254740992", ir4: 1 },
        { l: "9007199254740993", s: "9007199254740993", ir4: 2 },
        { l: "9007199254740992.00", s: "9007199254740993.0", ir4: 3 },
    ];
    data = render();
    assert.deepEqual(data.labels, ["9007199254740992", "9007199254740993"]);
    assert.deepEqual(data.datasets.map(d => [d.label, d.values]), [
        ["9007199254740992", [1, null]], ["9007199254740993", [3, 2]],
    ]);
});

test("a label × metric table uses each metric id's exact presentation and fills date gaps per aggregation", t => {
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({}));
    const chart = { kind: "chart", type: "area", stack: "stacked", label: "D", bucket: "month",
        values: [{ id: "ir9", col: "N", fn: "avg" }, { id: "ir2", col: "N", fn: "sum" }] };
    const w = { doc: reportState({}, chart, { labels: { ir2: "Total", ir9: "Average" },
        formats: { ir9: { mask: "0.00" }, ir2: { mask: "0" } } }), lastResult: {
            columns: [{ name: "ir2", type: "number" }, { name: "D", type: "date" }, { name: "ir9", type: "number" }],
            rows: [{ D: "2026-01-01", ir2: 100, ir9: "9.125" }, { D: "2026-03-01", ir2: 50, ir9: "4.50" }] } };
    const container = document.createElement("div");
    const spec = renderChartView(w, container, { renderChart: (_, data) => data });
    assert.equal(spec.stacked, true);
    assert.deepEqual([...container.querySelectorAll("th")].map(th => th.textContent), ["D", "Average", "Total"]);
    assert.deepEqual([...container.querySelectorAll("tbody tr")].map(tr => [...tr.children].map(td => td.textContent)), [
        ["Jan 2026", "9.13", "100"], ["Feb 2026", "", "0"], ["Mar 2026", "4.50", "50"],
    ]);
    assert.deepEqual(spec.datasets.map(d => d.values), [[9.125, null, 4.5], [100, 0, 50]]);
    let preview;
    renderChartView(w, container, { renderChart: () => null }, count => { preview = count; });
    assert.equal(preview, 6);
    assert.equal(container.querySelector("table"), null);
});

test("series date gaps respect the total result-row cap", t => {
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({}));
    const chart = { kind: "chart", type: "line", label: "D", bucket: "month", series: "S", values: [{ id: "ir1", fn: "count" }] };
    const w = { doc: reportState({}, chart), schema: { limits: { maxChartPoints: 6 } },
        lastResult: { columns: [{ name: "D", type: "date" }, { name: "S", type: "text" }, { name: "ir1", type: "number" }],
            rows: ["2026-01-01", "2026-03-01"].flatMap(D => ["A", "B"].map(S => ({ D, S, ir1: 1 }))) } };
    const container = document.createElement("div");
    const render = () => renderChartView(w, container, { renderChart: (_, spec) => spec });
    assert.deepEqual(render().datasets.map(d => d.values), [[1, 0, 1], [1, 0, 1]]);
    w.schema.limits.maxChartPoints = 5;
    assert.deepEqual(render().datasets.map(d => d.values), [[1, 1], [1, 1]]);
    assert.match(container.querySelector("p").textContent, /limit of 5/);
});

test("metric controls keep keyboard focus on a surviving row and on the eighth added row", async t => {
    const w = document.body.appendChild(document.createElement("div"));
    w.attachShadow({ mode: "open" });
    t.after(() => w.remove());
    const columns = [{ name: "N", type: "number" }, { name: "L", type: "text" }];
    w.schema = { columns, features: ["chart"], visualizationPreview: "manual",
        capabilities: { chartAggregateFunctions: { number: ["count", "sum"], text: ["count"] } } };
    w.doc = reportState({}, { kind: "chart", type: "line", label: "L", values: [{ id: "ir1", col: "N", fn: "sum" }] });
    w.doc.tables.base.schema = columns;
    w.t = (key, values) => translate("en", key, values);
    openViewDialog(w, "chart");
    const dialog = w.shadowRoot.querySelector('[role="dialog"]');
    const button = label => [...dialog.querySelectorAll("button")].find(b => b.textContent === label);
    await chooseField(dialog, "Series", "N");
    assert.equal(button("Add value"), undefined);
    assert.ok(![...field(dialog, "Function").querySelectorAll("option")].some(o => o.value === ""));
    await chooseType(dialog, "Pie");
    await chooseField(dialog, "Label", "N");
    await chooseField(dialog, "Label", "L");
    await chooseType(dialog, "Line");
    assert.equal(field(dialog, "Series").querySelector("select").value, "N");
    await chooseField(dialog, "Series", "");
    button("Add value").click(); await tick();
    assert.equal(field(dialog, "Series"), undefined);
    button("Remove value 2").focus();
    button("Remove value 2").click(); await tick();
    assert.equal(w.shadowRoot.activeElement, dialog.querySelector("fieldset select"));
    for (let n = 2; n <= 8; n++) {
        button("Add value").focus();
        button("Add value").click(); await tick();
    }
    assert.equal(button("Add value"), undefined);
    assert.equal(w.shadowRoot.activeElement, dialog.querySelectorAll("fieldset")[7].querySelector("select"));
    assert.equal(field(dialog, "Stacking"), undefined);
    await chooseType(dialog, "Area");
    assert.ok(field(dialog, "Stacking"));
    await chooseType(dialog, "Donut");
    assert.equal(dialog.querySelectorAll("fieldset").length, 1);
    assert.equal(field(dialog, "Stacking"), undefined);
    dialog.querySelector(".ir-dialog-x").click();
});

test("mixed numeric and SQLite text keys retain raw text, exact unsafe integers and distinct nulls", t => {
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({}));
    const chart = { kind: "chart", type: "line", label: "L", series: "S", values: [{ id: "ir1", fn: "count" }] };
    const w = { doc: reportState({}, chart), lastResult: { columns: [
        { name: "L", type: "number" }, { name: "S", type: "number" }, { name: "ir1", type: "number" }], rows: [
        { L: "1000000000000000128", S: null, ir1: 1 },
        { L: Number("1000000000000000128"), S: "Pending", ir1: 2 },
        { L: "Pending", S: Number("1000000000000000128"), ir1: 3 },
        { L: null, S: "1000000000000000128", ir1: 4 },
        { L: 1e21, S: "1000000000000000000000", ir1: 5 },
        { L: "1000000000000000000000", S: "Pending", ir1: 6 },
        { L: null, S: 1e21, ir1: 7 },
    ] } };
    const spec = renderChartView(w, document.createElement("div"), { renderChart: (_, data) => data });
    assert.deepEqual(spec.labels, ["1000000000000000128", "Pending", "(blank)", "1000000000000000000000"]);
    assert.deepEqual(spec.datasets.map(d => [d.label, d.values]), [
        ["(blank)", [1, null, null, null]], ["1000000000000000128", [null, 3, 4, null]],
        ["1000000000000000000000", [null, null, 7, 5]], ["Pending", [2, null, null, 6]],
    ]);
});

test("sparse date series fill interior pairs only and roll back all virtual points when the limit is reached", t => {
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", () => ({}));
    const chart = { kind: "chart", type: "line", label: "D", bucket: "month", series: "S", values: [{ id: "ir1", col: "N", fn: "sum" }] };
    const w = { doc: reportState({}, chart), schema: { limits: { maxChartPoints: 6 } }, lastResult: {
        columns: [{ name: "D", type: "date" }, { name: "S", type: "text" }, { name: "ir1", type: "number" }],
        rows: [{ D: "2026-01-01T00:00:00", S: "A", ir1: 1 }, { D: "2026-02-01T00:00:00", S: "B", ir1: 2 },
            { D: "2026-04-01T00:00:00", S: "A", ir1: null }] } };
    const container = document.createElement("div");
    const render = () => renderChartView(w, container, { renderChart: (_, spec) => spec });
    assert.deepEqual(render().datasets.map(d => d.values), [[1, 0, 0, null], [null, 2, null, null]]);
    assert.match(container.querySelector("canvas").getAttribute("aria-label"), /5 data points/);
    w.lastResult.rows.reverse();
    chart.values[0].fn = "avg";
    assert.deepEqual(render().datasets.map(d => d.values), [[null, null, null, 1], [null, null, 2, null]]);
    w.schema.limits.maxChartPoints = 4;
    chart.values[0].fn = "sum";
    assert.deepEqual(render().datasets.map(d => d.values), [[null, null, 1], [null, 2, null]]);
    assert.match(container.querySelector("p").textContent, /limit of 4/);
});

test("Chart.js draws stable colors and dashes, an informational legend, stacked axes and a donut cutout", async t => {
    const { renderChart } = await import("../../src/client/chart/render.js");
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", function () {
        return new Proxy({ canvas: this, measureText: () => ({ width: 10 }) }, {
            get: (target, key) => key in target ? target[key] : () => {},
        });
    });
    const view = { kind: "chart", type: "Line", label: "L", series: "S", values: [{ id: "ir1", fn: "count" }] };
    const w = { doc: reportState({}, view), lastResult: { columns: [{ name: "L", type: "text" }, { name: "S", type: "text" },
        { name: "ir1", type: "number" }], rows: ["B", "A"].map(S => ({ L: "x", S, ir1: 2 })) } };
    const container = document.createElement("div");
    const charts = [];
    t.after(() => charts.forEach(chart => chart.destroy()));
    const draw = () => {
        const chart = renderChartView(w, container, { renderChart }, () => {});
        charts.push(chart);
        return chart;
    };
    let chart = draw();
    const styles = chart.legend.legendItems.map(item => [item.text, item.strokeStyle, item.lineDash]);
    assert.equal(chart.options.plugins.legend.display, true);
    assert.equal(chart.options.plugins.legend.onClick, null);
    assert.notDeepEqual(styles[0].slice(1), styles[1].slice(1));
    assert.notDeepEqual(styles[0][2], styles[1][2]);
    w.lastResult.rows.pop();
    chart = draw();
    assert.equal(chart.options.plugins.legend.display, false);
    assert.deepEqual([chart.data.datasets[0].label, chart.data.datasets[0].borderColor, chart.data.datasets[0].borderDash], styles[1]);
    w.lastResult.rows.push({ L: "x", S: "A", ir1: 2 });
    view.type = "Area"; view.stack = "Stacked";
    chart = draw();
    assert.equal(chart.options.scales.x.stacked, true);
    assert.equal(chart.options.scales.y.stacked, true);
    assert.equal(chart.data.datasets[1].fill, "stack");
    view.type = "Bar"; view.orientation = "Horizontal";
    assert.equal(draw().options.indexAxis, "y");
    delete view.series; delete view.stack; delete view.orientation;
    view.type = "Pie"; view.hole = true;
    chart = draw();
    assert.equal(chart.config.type, "pie");
    assert.equal(chart.options.cutout, "50%");
    assert.match(container.querySelector("canvas").getAttribute("aria-label"), /Donut chart/);
    assert.equal(typeof chart.options.plugins.legend.onClick, "function");
});

test("point and KPI drafts preserve role ids, stage-specific fields, and retire dimensions on a KPI switch", () => {
    const columns = ["Label", "Series", "X", "Y", "Size"].map((name, i) => ({ name, type: i < 2 ? "text" : "number" }));
    const chart = { kind: "chart", type: "Bubble", label: "Label", series: "Series", labelAxisTitle: "Amount",
        values: [{ id: "ir5", col: "X", fn: "sum" }, { id: "ir7", col: "Y", fn: "avg" }, { id: "ir8", col: "Size", fn: "max" }] };
    const doc = reportState({}, chart, { labels: { ir7: "Average", Series: "Region" }, formats: { Series: { mask: "0" } },
        sorts: [{ col: "Series", dir: "asc" }, { col: "ir7", dir: "desc" }] });
    const draft = draftFrom("chart", chart, columns);
    const shape = (type, change = {}) => shapeFrom(doc, { ...switchType(draft, type), ...change }, chart, columns);
    assert.deepEqual(shape("bubble"), { ...chart, type: "bubble" });
    assert.deepEqual(shape("scatter").values, chart.values.slice(0, 2));
    const raw = shape("bubble", { label: "" });
    assert.equal(raw.series, "Series");
    assert.equal(raw.label, undefined);
    assert.ok(raw.values.every(m => !m.fn));
    assert.equal(ready({ ...draft, label: "", values: [{ col: "Label" }, { col: "Y" }, { col: "Size" }] }, columns), false);
    assert.deepEqual(shape("kpi"), { kind: "chart", type: "kpi", values: chart.values });
    writeView(doc, switchType(draft, "kpi"), { location: { tableId: "chart", composableIndex: 0, composable: chart } }, columns);
    const nodes = doc.tables.chart.composables;
    assert.deepEqual(nodes.find(n => n.kind === "labels").labels, { ir7: "Average" });
    assert.ok(!nodes.find(n => n.kind === "formats")?.formats.Series);
    assert.deepEqual(nodes.find(n => n.kind === "sort").sorts, [{ col: "ir7", dir: "desc" }]);
});

test("the point gallery uses two numeric inputs and switches between required raw roles and grouped functions", async t => {
    const w = document.body.appendChild(document.createElement("div"));
    w.attachShadow({ mode: "open" });
    t.after(() => w.remove());
    const columns = [{ name: "L", type: "text" }, { name: "A", type: "number" }, { name: "B", type: "number" }];
    w.schema = { columns, features: ["chart"], visualizationPreview: "manual",
        capabilities: { chartAggregateFunctions: { number: ["count", "sum", "avg"], text: ["count", "countDistinct"] } } };
    w.doc = reportState();
    w.doc.tables.base.schema = columns;
    w.t = (key, values) => translate("en", key, values);
    let applied;
    w.apply = mutate => { mutate(w.doc); applied = chartStageOf(w.doc); };
    const open = () => { openViewDialog(w, "chart"); return w.shadowRoot.querySelector('[role="dialog"]'); };
    let dialog = open();
    await chooseType(dialog, "Bubble");
    const group = name => [...dialog.querySelectorAll("fieldset")].find(f => f.querySelector("legend").textContent === name);
    assert.deepEqual([...dialog.querySelectorAll("legend")].map(l => l.textContent), ["X", "Y", "Size"]);
    assert.equal(field(dialog, "Function"), undefined);
    assert.deepEqual([...group("X").querySelectorAll("option")].map(o => o.value), ["", "A", "B"]);
    dialog.querySelector("form").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    assert.ok(w.shadowRoot.activeElement === field(group("X"), "Column").querySelector("select"), "incomplete Apply focuses X");
    await chooseField(group("Size"), "Column", "B");
    await chooseField(group("Y"), "Column", "B");
    await chooseField(group("X"), "Column", "A");
    await chooseField(dialog, "Label", "L");
    await chooseField(group("X"), "Function", "sum");
    await chooseType(dialog, "Scatter");
    assert.equal(group("Size"), undefined);
    assert.equal(field(dialog, "By"), undefined);
    await chooseType(dialog, "KPI tiles");
    assert.equal(field(dialog, "Label"), undefined);
    assert.equal(field(dialog, "Series"), undefined);
    assert.equal(dialog.querySelector("details"), null);
    await chooseType(dialog, "Bubble");
    assert.equal(field(group("X"), "Function").querySelector("select").value, "sum");
    assert.equal(field(group("Size"), "Column").querySelector("select").value, "B");
    await chooseField(dialog, "Label", "");
    dialog.querySelector(".ir-btn-primary").click(); await tick();
    assert.deepEqual(applied.values.map(m => m.col), ["A", "B", "B"]);
    assert.ok(applied.values.every(m => !m.fn));
    assert.equal(applied.sort, undefined);
    w.doc = reportState();
    w.doc.tables.base.schema = columns.slice(0, 2);
    dialog = open();
    const names = [...dialog.querySelectorAll('[role="radio"]')].map(r => r.textContent);
    assert.ok(!names.includes("Scatter") && !names.includes("Bubble") && names.includes("KPI tiles"));
    dialog.querySelector(".ir-dialog-x").click();
    const saved = { kind: "chart", type: "bubble", label: "L", values: [{ id: "ir1", fn: "count" },
        { id: "ir2", col: "L", fn: "countDistinct" }, { id: "ir3", col: "L", fn: "count" }] };
    w.doc = reportState({}, saved);
    w.doc.tables.base.schema = columns.slice(0, 1);
    dialog = open();
    assert.ok(![...dialog.querySelectorAll('[role="radio"]')].some(r => ["Scatter", "Bubble"].includes(r.textContent)));
    assert.equal(dialog.querySelector('[role="radio"][aria-checked="true"]'), null);
    assert.equal(dialog.querySelector('[role="radio"][tabindex="0"]').textContent, "Bar");
    assert.deepEqual([...dialog.querySelectorAll("legend")].map(l => l.textContent), ["X", "Y", "Size"]);
    assert.equal(field(group("Y"), "Function").querySelector("select").value, "countDistinct");
    dialog.querySelector(".ir-btn-primary").click(); await tick();
    assert.deepEqual(JSON.parse(JSON.stringify(applied)), saved);
    dialog = open();
    const first = dialog.querySelector('[role="radio"]');
    first.focus();
    first.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    await tick();
    assert.equal(dialog.querySelector('[role="radio"][aria-checked="true"]').textContent, "Column");
    assert.equal(w.shadowRoot.activeElement?.textContent, "Column");
    dialog.querySelector(".ir-dialog-x").click();
});

test("point charts keep row identity, exact table and tooltip coordinates, numeric axes and area-scaled bubble sizes", async t => {
    const { renderChart } = await import("../../src/client/chart/render.js");
    t.mock.method(window.HTMLCanvasElement.prototype, "getContext", function () {
        return new Proxy({ canvas: this, measureText: () => ({ width: 10 }) }, {
            get: (target, key) => key in target ? target[key] : () => {},
        });
    });
    const view = { kind: "chart", type: "Bubble", label: "L", series: "S", labelAxisTitle: "Amount", valueAxisTitle: "Units",
        values: [{ id: "ir5", col: "X", fn: "sum" }, { id: "ir2", col: "Y", fn: "avg" }, { id: "ir8", col: "N", fn: "sum" }] };
    const w = { doc: reportState({}, view, { labels: { ir5: "Net", ir2: "Cases", ir8: "Weight" }, formats: { ir5: { mask: "0.00" } } }),
        lastResult: { columns: [{ name: "ir8", type: "number" }, { name: "ir2", type: "number" }, { name: "s", type: "text" },
            { name: "ir5", type: "number" }, { name: "l", type: "text" }], rows: [
            { l: "Q", s: "Z", ir5: "9007199254740993.25", ir2: 4, ir8: 16 },
            { l: "R", s: "A", ir5: 7, ir2: 8, ir8: 4 },
            { l: "R", s: "Z", ir5: 5, ir2: null, ir8: 9 },
            { l: "S", s: "A", ir5: 7, ir2: 10, ir8: 0 },
        ] } };
    const container = document.createElement("div");
    const module = { renderChart: (_, spec) => spec };
    const data = renderChartView(w, container, module);
    assert.match(container.querySelector("canvas").getAttribute("aria-label"), /Bubble chart.*3 data points/);
    assert.deepEqual([...container.querySelectorAll("th")].map(th => th.textContent), ["l", "s", "X (Net)", "Y (Cases)", "Size (Weight)"]);
    assert.deepEqual([...container.querySelectorAll("tbody tr")].map(r => [...r.children].map(c => c.textContent)), [
        ["Q", "Z", "9007199254740993.25", "4", "16"], ["R", "A", "7.00", "8", "4"],
        ["R", "Z", "5.00", "", "9"], ["S", "A", "7.00", "10", "0"],
    ]);
    assert.deepEqual(data.datasets.map(d => [d.label, d.values]), [
        ["A", [{ x: 7, y: 8, r: 10 }, { x: 7, y: 10, r: 0 }]],
        ["Z", [{ x: Number("9007199254740993.25"), y: 4, r: 20 }]],
    ]);
    const bubble = renderChart(container.querySelector("canvas"), { ...data, preview: true });
    t.after(() => bubble.destroy());
    assert.equal(bubble.config.type, "bubble");
    assert.equal(bubble.scales.x.type, "linear");
    assert.equal(bubble.scales.y.type, "linear");
    assert.equal(bubble.scales.x.options.title.text, "Amount");
    assert.equal(bubble.scales.y.options.title.text, "Units");
    assert.deepEqual(bubble.options.plugins.tooltip.callbacks.label({ datasetIndex: 1, dataIndex: 0 }),
        ["l: Q", "s: Z", "X (Net): 9007199254740993.25", "Y (Cases): 4", "Size (Weight): 16"]);
    delete view.label; delete view.series; view.type = "Scatter"; view.values = view.values.slice(0, 2).map(m => ({ id: m.id, col: m.col }));
    w.lastResult.rows[2].ir2 = "unavailable";
    const scatter = renderChartView(w, container, { renderChart: (canvas, spec) => renderChart(canvas, { ...spec, preview: true }) });
    t.after(() => scatter.destroy());
    assert.equal(scatter.config.type, "scatter");
    assert.deepEqual([...container.querySelectorAll("th")].map(th => th.textContent), ["X (Net)", "Y (Cases)"]);
    assert.deepEqual(scatter.data.datasets[0].data.map(p => p.x), [Number("9007199254740993.25"), 7, 7]);
    assert.equal(scatter.scales.x.type, "linear");
});

test("a preview rewritten to a partially projected KPI produces zero tiles and never requests Chart.js", async t => {
    const w = document.body.appendChild(document.createElement("div"));
    w.attachShadow({ mode: "open" });
    t.after(() => w.remove());
    const columns = [{ name: "L", type: "text" }];
    w.schema = { columns, features: ["chart"], visualizationPreview: "manual" };
    w.doc = reportState();
    w.doc.tables.base.schema = columns;
    w.t = (key, values) => translate("en", key, values);
    let chartLoads = 0;
    w.drawPreviewChart = () => { chartLoads++; return Promise.resolve(); };
    const kpi = { kind: "chart", type: "kpi", values: [{ id: "ir4", fn: "count" }, { id: "ir5", fn: "count" }] };
    w.previewQuery = async () => ({ document: reportState({}, kpi), columns: [{ name: "ir5", type: "number" }], rows: [{ ir5: 4 }] });
    openViewDialog(w, "chart");
    const dialog = w.shadowRoot.querySelector('[role="dialog"]');
    await chooseField(dialog, "Label", "L");
    [...dialog.querySelectorAll("button")].find(b => b.textContent === "Preview").click();
    await until(() => dialog.querySelector('[role="status"]').textContent === "0 tiles", "a partial KPI projection");
    assert.equal(chartLoads, 0);
    assert.equal(dialog.querySelector("dl, canvas"), null);
    dialog.querySelector(".ir-dialog-x").click();
});
