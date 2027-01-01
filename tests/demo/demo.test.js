import assert from "node:assert/strict";
import { createReadStream, readdirSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";

// Serve only published files. Mount below a path to cover static hosts that use a project prefix.
let server, browser, page;
const loadedAssets = new Set();
before(async () => {
    const directory = path.resolve("demo");
    const files = new Map();
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const filename = path.join(entry.parentPath ?? entry.path, entry.name);
        files.set("/sample/" + path.relative(directory, filename).split(path.sep).join("/"), filename);
    }
    const types = { ".wasm": "application/wasm", ".js": "text/javascript", ".html": "text/html", ".json": "application/json" };
    server = createServer((request, response) => {
        const url = new URL(request.url, "http://localhost");
        const file = files.get(url.pathname === "/sample/" ? "/sample/index.html" : url.pathname);
        if (!file) return response.writeHead(404).end();
        response.setHeader("Content-Type", types[path.extname(file)] ?? "application/octet-stream");
        createReadStream(file).pipe(response);
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    browser = await chromium.launch({ channel: process.env.IR_DEMO_BROWSER_CHANNEL || undefined });
    page = await browser.newPage();
    page.on("response", response => {
        if (response.ok()) loadedAssets.add(new URL(response.url()).pathname);
    });
    await page.goto("http://127.0.0.1:" + server.address().port + "/sample/");
    await page.getByRole("button", { name: "New Order" }).waitFor();
});

after(async () => {
    await browser?.close();
    server?.closeAllConnections();
    if (server) await new Promise(resolve => server.close(resolve));
});

function request(url, body, method = body === undefined ? "GET" : "POST") {
    return page.evaluate(async ({ url, method, body }) => {
        const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const content = response.headers.get("content-type") ?? "";
        return { status: response.status, truncated: response.headers.get("X-IR-Truncated"),
            value: content.includes("json") ? await response.json() : await response.text() };
    }, { url, method, body });
}

const reports = "/api/reports";
const state = (...composables) => ({ activeTable: "base", tables: { base: { from: "definition", composables } } });

test("all four definitions load through the published runtime, including their defaults and feature gates", async () => {
    assert.ok([...loadedAssets].some(asset => /^\/sample\/_framework\/InteractiveReport\.Core(?:\.[\w-]+)?\.wasm$/.test(asset)));
    const configs = await request(reports);
    assert.deepEqual(configs.value.map(item => item.name), ["orders", "big-orders", "orders-kiosk", "ordersByPeriod"]);
    for (const { name } of configs.value) {
        const schema = await request(reports + "/" + name + "/schema");
        const initial = await request(reports + "/" + name + "/default?pageSize=3");
        assert.equal(schema.status, 200, JSON.stringify(schema.value));
        assert.equal(initial.status, 200, JSON.stringify(initial.value));
        if (name === "orders") {
            assert.equal(Number(initial.value.result.totalRows), 500);
            assert.equal(initial.value.result.rows.length, 3);
            assert.equal(schema.value.editLink.mode, "event");
            assert.equal(schema.value.columns.find(column => column.name === "ORDER_DATE").type, "date");
        } else if (name === "big-orders") {
            assert.ok(initial.value.result.rows.every(row => Number(row.AMOUNT) > 5000));
            assert.ok(initial.value.result.breakTotals.length);
        } else if (name === "orders-kiosk") {
            assert.deepEqual(schema.value.features, ["search", "sort", "download"]);
            assert.equal((await request(reports + "/" + name + "/saved", {})).status, 403);
        } else {
            assert.equal(schema.value.timeZone, "America/Edmonton");
            assert.ok(schema.value.parameters.some(parameter => parameter.name === "period"));
        }
    }
});

test("computed, filtered, chart, pivot and calendar tables, LOVs, validation and period binds run on SQLite", async () => {
    const doc = state({ kind: "compute", computed: [{ id: "ir1", expr: "AMOUNT + 10" }] },
        { kind: "filter", filters: [{ expr: "ir1 > 20000" }] });
    const query = await request(reports + "/orders/query", doc);
    assert.equal(query.status, 200, JSON.stringify(query.value));
    assert.ok(query.value.rows.length > 0);
    assert.ok(query.value.rows.every(row => Number(row.ir1) > 20000));
    const lov = await request(reports + "/orders/lov", { document: doc, table: "base", column: "REGION", search: "NOR" });
    assert.deepEqual(lov.value.items, ["NORTH"]);
    const chart = await request(reports + "/orders/query", state({ kind: "chart", type: "bar", label: "REGION",
        values: [{ id: "ir1", fn: "count" }] }));
    assert.equal(chart.status, 200, JSON.stringify(chart.value));
    assert.equal(chart.value.rows.reduce((sum, row) => sum + Number(row.ir1), 0), 500);
    const pivot = await request(reports + "/orders/query", state({ kind: "pivot", rows: ["REGION"], cols: ["STATUS"],
        values: [{ id: "ir1", col: "ORDER_ID", fn: "count" }] }));
    assert.equal(pivot.status, 200, JSON.stringify(pivot.value));
    assert.equal(pivot.value.rows.length, 4);
    const count = pivot.value.rows.flatMap(row => Object.entries(row).filter(([name]) => name !== "REGION"));
    assert.equal(count.reduce((sum, [, value]) => sum + Number(value), 0), 500);
    const calendar = await request(reports + "/orders/query", {
        ...state({ kind: "calendar", start: "ORDER_DATE", title: "CUSTOMER" }),
        range: { from: "2025-01-01", to: "2025-02-01" },
    });
    assert.equal(calendar.status, 200, JSON.stringify(calendar.value));
    assert.ok(calendar.value.rows.length);
    assert.ok(calendar.value.rows.every(row => row.ORDER_DATE.startsWith("2025-01")));
    const period = await request(reports + "/ordersByPeriod/query", { ...state(),
        parameters: { period: { from: "2025-01-01", to: "2025-12-31" }, region: "WEST" } });
    assert.equal(period.status, 200, JSON.stringify(period.value));
    assert.ok(period.value.rows.length);
    assert.ok(period.value.rows.every(row => row.REGION === "WEST" && row.ORDER_DATE.startsWith("2025")));
    const invalid = await request(reports + "/ordersByPeriod/query", { parameters: { period: { from: "bad", to: "2025-01-01" } } });
    assert.equal(invalid.status, 400);
    assert.ok(invalid.value.validation["parameters.period.from"]);
});

test("saved views reload, update and delete and every download format works, with the rendered report labels", async () => {
    const doc = state({ kind: "labels", labels: { CUSTOMER: "Client name" } });
    const saved = await request(reports + "/orders/saved", { title: "Demo view", state: doc });
    assert.equal(saved.status, 201, JSON.stringify(saved.value));
    const id = saved.value.id;
    assert.equal((await request(reports + "/orders/" + id)).value.summary.title, "Demo view");
    assert.equal((await request(reports + "/" + id, { title: "Renamed view" }, "PUT")).status, 200);
    assert.ok((await request(reports + "/orders")).value.some(view => view.title === "Renamed view"));
    for (const format of ["csv", "html"]) {
        const downloaded = await request("/api/download/orders/" + format, doc);
        assert.equal(downloaded.status, 200);
        assert.equal(downloaded.truncated, "false");
        assert.match(downloaded.value, /Client name/);
        assert.match(downloaded.value, /Acme Corp/);
    }
    // A workbook is a zip archive, whose first bytes are the letters PK.
    const workbook = await request("/api/download/orders/xlsx", doc);
    assert.equal(workbook.status, 200);
    assert.match(workbook.value, /^PK/);
    assert.match(workbook.value, /xl\/worksheets\/sheet1\.xml/);
    assert.equal((await request(reports + "/" + id, undefined, "DELETE")).status, 204);
    assert.equal((await request(reports + "/orders/" + id)).status, 404);
});

test("the page editor creates, edits and deletes an order in the report database", async () => {
    await page.getByRole("button", { name: "New Order" }).click();
    await page.getByLabel("Customer", { exact: true }).fill("Browser sample");
    await page.getByLabel("Amount", { exact: true }).fill("123.45");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator("#status").filter({ hasText: "created." }).waitFor();
    const doc = { ...state(), search: "Browser sample" };
    const created = await request(reports + "/orders/query", doc);
    assert.equal(created.value.rows.length, 1);
    await page.getByRole("searchbox", { name: "Search" }).fill("Browser sample");
    await page.getByRole("button", { name: "Go", exact: true }).click();
    const pencil = page.getByRole("row").filter({ hasText: "Browser sample" }).locator(".ir-cell-edit");
    await pencil.click();
    await page.getByLabel("Amount", { exact: true }).fill("777.11");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.locator("#status").filter({ hasText: "updated." }).waitFor();
    const edited = await request(reports + "/orders/query", doc);
    assert.equal(Number(edited.value.rows[0].AMOUNT), 777.11);
    await pencil.click();
    page.once("dialog", dialog => dialog.accept());
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await page.locator("#status").filter({ hasText: "deleted." }).waitFor();
    assert.equal((await request(reports + "/orders/query", doc)).value.rows.length, 0);
});
