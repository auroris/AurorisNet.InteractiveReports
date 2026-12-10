import { expect, test } from "@playwright/test";
import { build } from "esbuild";

let fixture;
test.beforeAll(async () => {
    const { outputFiles } = await build({
        entryPoints: ["tests/ui/e2e/host-fixture.js"],
        bundle: true, write: false, minify: true,
        alias: { preact: "preact-host" },
        define: { "process.env.NODE_ENV": '"production"' },
    });
    fixture = outputFiles[0].text;
});

// All probes live in a Playwright handle, so the test adds no globals of its own.
async function watchHost(page) {
    return page.evaluateHandle(() => {
        const globals = new Set(Object.getOwnPropertyNames(window));
        const head = document.head.innerHTML;
        const sheets = document.adoptedStyleSheets.length;
        const listeners = [];
        const restore = [];
        for (const [name, target] of [["window", window], ["document", document]]) {
            const descriptor = Object.getOwnPropertyDescriptor(target, "addEventListener");
            const add = target.addEventListener;
            target.addEventListener = function (type, ...args) {
                // Chart.js probes passive option support with a null callback, which installs no listener.
                if (args[0] != null) listeners.push(name + "." + type);
                return add.call(this, type, ...args);
            };
            restore.push(() => {
                if (descriptor) Object.defineProperty(target, "addEventListener", descriptor);
                else delete target.addEventListener;
            });
        }
        const mutations = [];
        const allowed = document.querySelectorAll("interactive-report, #react-host, #preact-host, #zone-host");
        const record = records => {
            for (const { target, type } of records) {
                if (!Array.from(allowed).some(root => root.contains(target)))
                    mutations.push(type + " on " + target.nodeName);
            }
        };
        const observer = new MutationObserver(record);
        observer.observe(document, { childList: true, attributes: true, characterData: true, subtree: true });
        return () => {
            record(observer.takeRecords());
            observer.disconnect();
            restore.forEach(fn => fn());
            return {
                globals: Object.getOwnPropertyNames(window).filter(name => !globals.has(name)),
                headChanged: document.head.innerHTML !== head,
                sheetsChanged: document.adoptedStyleSheets.length !== sheets,
                mutations, listeners,
            };
        };
    });
}

async function finishWatch(watch) {
    const { listeners, ...changes } = await watch.evaluate(finish => finish());
    await watch.dispose();
    expect(changes).toEqual({ globals: [], headChanged: false, sheetsChanged: false, mutations: [] });
    return listeners;
}

async function loadHost(page) {
    await page.addScriptTag({ content: fixture });
    await expect(page.getByRole("button", { name: "React 0", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Preact 0", exact: true })).toBeVisible();
}

async function exerciseReport(page) {
    await page.getByRole("searchbox", { name: "Search" }).fill("Acme Corp");
    const queried = page.waitForResponse(r => r.url().endsWith("/orders/query") && r.ok());
    await page.getByRole("button", { name: "Go", exact: true }).click();
    await queried;
    const actions = page.getByRole("button", { name: "Actions", exact: true });
    await actions.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await actions.click();
    await page.getByRole("menuitem", { name: "Filter…", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.locator(".ir-dialog-title-draggable").press("Alt+ArrowRight");
    await page.setViewportSize({ width: 720, height: 720 });
    await expect.poll(() => dialog.evaluate(el => el.getBoundingClientRect().right)).toBeLessThanOrEqual(721);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(dialog).toHaveCount(0);
}

for (const hostFirst of [true, false]) {
    test(`the report is isolated when the host loads ${hostFirst ? "first" : "last"}`, async ({ page }) => {
        await page.goto("/isolation.html");
        // Host configuration uses the public document seed so the measured UI can switch to a real dated table.
        await page.evaluate(() => {
            document.querySelector("interactive-report").initialDocument = { activeTable: "base", tables: {
                base: { from: "definition", composables: [{ kind: "compute",
                    computed: [{ id: "ir1", expr: "TO_DATE(ORDER_DATE)" }] }] },
                dates: { from: "base", composables: [{ kind: "calendar", start: "ir1", title: "CUSTOMER" }] },
            } };
        });
        if (hostFirst) await loadHost(page);
        const startup = await watchHost(page);
        await page.evaluate(() => import("/api/reports/ui/ir.js"));
        await expect(page.getByRole("table")).toBeVisible();
        const listeners = await finishWatch(startup);
        if (!hostFirst) await loadHost(page);

        const meter = page.locator("#zone-host");
        const kpiWatch = await watchHost(page);
        const kpiTasks = await meter.evaluate(el => el.tasks);
        await page.getByRole("button", { name: "Chart", exact: true }).click();
        const tilesEditor = page.getByRole("dialog", { name: "Visualize" });
        await tilesEditor.getByRole("radio", { name: "KPI tiles" }).click();
        const tilesPreview = tilesEditor.getByRole("region", { name: "Preview" });
        await expect(tilesPreview.locator("dl dt")).toHaveText("Count");
        await expect(tilesPreview.locator("dl dd")).toHaveText(/[1-9]/);
        await tilesEditor.getByRole("button", { name: "Cancel" }).click();
        await expect(tilesEditor).toHaveCount(0);
        expect(await finishWatch(kpiWatch)).toEqual(["document.keydown"]);
        expect(await meter.evaluate(el => el.tasks) - kpiTasks).toBeLessThanOrEqual(192);

        const before = await meter.evaluate(el => el.tasks);
        const interaction = await watchHost(page);
        await exerciseReport(page);
        for (const name of ["React", "Preact"]) {
            await page.getByRole("button", { name: name + " 0", exact: true }).click();
            await expect(page.getByRole("button", { name: name + " 1", exact: true })).toBeVisible();
        }
        listeners.push(...await finishWatch(interaction));
        expect(listeners.sort()).toEqual(["document.keydown", "document.pointermove"]);
        const scheduled = await meter.evaluate(el => el.tasks) - before;
        expect(scheduled).toBeGreaterThan(0);
        // Both load orders scheduled 176 tasks in six Chromium runs on 2026-12-09.
        expect(scheduled).toBeLessThanOrEqual(192);

        const builderWatch = await watchHost(page);
        const builderTasks = await meter.evaluate(el => el.tasks);
        await page.getByRole("button", { name: "Calendar", exact: true }).click();
        const builder = page.getByRole("dialog", { name: "Visualize" });
        const gallery = builder.getByRole("radiogroup", { name: "Visualization type" });
        await expect(gallery.getByRole("radio", { name: "Calendar" })).toBeChecked();
        await gallery.getByRole("radio", { name: "Calendar" }).press("Home");
        await gallery.getByRole("radio", { name: "Bar", exact: true }).press("ArrowRight");
        await gallery.getByRole("radio", { name: "Column" }).press("ArrowRight");
        const line = gallery.getByRole("radio", { name: "Line" });
        await expect(line).toBeFocused();
        await expect(line).toBeChecked();
        await expect(gallery.locator('[tabindex="0"]')).toHaveCount(1);
        await builder.getByRole("combobox", { name: "Label", exact: true }).selectOption("CUSTOMER");
        const preview = builder.getByRole("region", { name: "Preview" });
        const canvas = preview.getByRole("img", { name: /Line chart/ });
        await expect(canvas).toBeVisible();
        const overflow = await canvas.evaluate(node => {
            const plot = node.getBoundingClientRect(), area = node.parentElement.getBoundingClientRect();
            return Math.max(plot.right - area.right, plot.bottom - area.bottom);
        });
        expect(overflow).toBeLessThanOrEqual(1);
        await expect(preview.getByText("View chart data")).toHaveCount(0);
        await gallery.getByRole("radio", { name: "Calendar" }).click();
        await expect(builder.getByLabel("Start date")).toHaveValue("ir1");
        await expect(preview.getByRole("status")).toContainText(/\d+ entr/i);
        // The existing dialog frame installs one Escape handler while open.
        expect(await finishWatch(builderWatch)).toEqual(["document.keydown"]);
        expect(await meter.evaluate(el => el.tasks) - builderTasks).toBeLessThanOrEqual(192);

        const calendarWatch = await watchHost(page);
        const calendarTasks = await meter.evaluate(el => el.tasks);
        await builder.getByRole("button", { name: "Apply" }).click();
        await expect(builder).toHaveCount(0);
        const grid = page.getByRole("grid");
        await expect(grid).toBeVisible();
        await expect(grid).toHaveCSS("table-layout", "fixed");
        const current = grid.locator('[tabindex="0"][data-day]');
        await current.focus();
        await current.press("PageDown");
        await expect(page.locator('[part~="surface"]')).toHaveAttribute("aria-busy", "false");
        await expect(grid.locator('[tabindex="0"][data-day]')).toBeFocused();
        expect(await finishWatch(calendarWatch)).toEqual([]);
        expect(await meter.evaluate(el => el.tasks) - calendarTasks).toBeLessThanOrEqual(192);
    });

    test(`parameter controls stay isolated when the host loads ${hostFirst ? "first" : "last"}`, async ({ page }) => {
        await page.goto("/isolation.html");
        await page.locator("interactive-report").evaluate(el => {
            el.id = "parameter-source";
            el.setAttribute("report", "ordersByPeriod");
            const csv = document.createElement("interactive-report");
            csv.setAttribute("report", "ordersByPeriod");
            csv.setAttribute("parameter-source", el.id);
            csv.setAttribute("report-title", "Download matching orders");
            csv.setAttribute("download-only", "");
            el.after(csv);
        });
        if (hostFirst) await loadHost(page);
        await page.evaluate(() => import("/api/reports/ui/ir.js"));
        const bar = page.getByRole("group", { name: "Report parameters" });
        await expect(bar).toBeVisible();
        const surface = page.locator('#parameter-source [part~="surface"]');
        await expect(surface).toHaveAttribute("aria-busy", "false");
        if (!hostFirst) await loadHost(page);

        const meter = page.locator("#zone-host");
        const watch = await watchHost(page);
        const tasks = await meter.evaluate(el => el.tasks);
        await bar.getByRole("combobox", { name: "Region" }).selectOption("EAST");
        await expect(bar.getByRole("status")).toContainText(/Apply/i);
        const query = page.waitForResponse(r => r.url().endsWith("/ordersByPeriod/query") && r.ok());
        await bar.getByRole("button", { name: "Apply", exact: true }).click();
        await query;
        await expect(surface).toHaveAttribute("aria-busy", "false");
        expect(await finishWatch(watch)).toEqual([]);
        expect(await meter.evaluate(el => el.tasks) - tasks).toBeLessThanOrEqual(192);

        const csv = page.getByRole("button", { name: "Download matching orders" });
        await expect(csv).toBeEnabled();
        const csvWatch = await watchHost(page);
        const csvTasks = await meter.evaluate(el => el.tasks);
        const download = page.waitForEvent("download");
        await csv.click();
        expect((await download).suggestedFilename()).toMatch(/\.csv$/i);
        await expect(csv).toBeEnabled();
        expect(await finishWatch(csvWatch)).toEqual([]);
        expect(await meter.evaluate(el => el.tasks) - csvTasks).toBeLessThanOrEqual(192);
    });
}

test("an application column class styles its cells independently of private calendar controls", async ({ page }) => {
    await page.route("**/host-classes.css", route => route.fulfill({
        contentType: "text/css", body: ".a { letter-spacing: 7px }",
    }));
    await page.goto("/isolation.html");
    await page.evaluate(async () => {
        const report = document.querySelector("interactive-report");
        report.setAttribute("stylesheet", "/host-classes.css");
        report.initialDocument = { activeTable: "base", tables: {
            base: { from: "definition", composables: [
                { kind: "compute", computed: [{ id: "ir1", expr: "TO_DATE(ORDER_DATE)" }] },
                { kind: "formats", formats: { CUSTOMER: { classes: ["a"] } } },
            ] },
            dates: { from: "base", composables: [{ kind: "calendar", start: "ir1", title: "CUSTOMER" }] },
        } };
        await import("/api/reports/ui/ir.js");
    });
    const cell = page.locator("td.a").first();
    await expect(cell).toHaveCSS("letter-spacing", "7px");
    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    const builder = page.getByRole("dialog", { name: "Visualize" });
    await builder.getByRole("button", { name: "Apply" }).click();
    await expect(builder).toHaveCount(0);
    const grid = page.getByRole("grid");
    await expect(grid).toHaveCSS("table-layout", "fixed");
    await expect(grid).toHaveClass(/\bir-/);
    await expect(grid).not.toHaveCSS("letter-spacing", "7px");
});
