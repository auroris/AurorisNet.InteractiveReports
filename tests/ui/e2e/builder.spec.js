import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { clickAction, createSavedState, deleteSavedState, loadSavedState, openWorkbench, waitForQuery } from "./support.js";

test("builds a weekly line chart and a calendar through the gallery and reloads both saved views", async ({ page, request }) => {
    // Workbench stores ORDER_DATE as text. Expose its dates through a computed column on the base table.
    const base = await createSavedState(request, {
        activeTable: "orders", tables: { orders: { from: "definition", composables: [
            { kind: "compute", computed: [{ id: "ir1", label: "Order date", expr: "TO_DATE(ORDER_DATE)" }] },
        ] } },
    }, "builder-grid");
    let saved;
    try {
        await openWorkbench(page);
        await loadSavedState(page, base);

        const builder = page.getByRole("dialog", { name: "Visualize" });
        const gallery = builder.getByRole("radiogroup", { name: "Visualization type" });
        const field = name => builder.getByRole("combobox", { name, exact: true });
        const apply = () => builder.getByRole("button", { name: "Apply", exact: true }).click();

        await page.getByRole("button", { name: "Chart", exact: true }).click();
        await gallery.getByRole("radio", { name: "Line", exact: true }).click();
        await field("Label").selectOption("ir1");
        await field("Group dates by").selectOption("week");
        await field("Week starts on").selectOption("sunday");
        await field("Column").selectOption("AMOUNT");
        await field("Function").selectOption("sum");
        const chartQuery = (await waitForQuery(page, apply)).request().postDataJSON();
        const chartTable = chartQuery.activeTable;
        const chart = chartQuery.tables[chartTable].composables.find(c => c.kind === "chart");
        expect(chart).toMatchObject({ type: "line", label: "ir1", bucket: "week", weekStart: "sunday" });
        expect(chart.values).toEqual([{ id: expect.stringMatching(/^ir[1-9]\d*$/), col: "AMOUNT", fn: "sum" }]);
        await expect(builder).toBeHidden();
        await expect(page.getByRole("img", { name: /Line chart/ })).toBeVisible();

        await waitForQuery(page, () => page.getByRole("button", { name: "Grid", exact: true }).click());
        await page.getByRole("button", { name: "Calendar", exact: true }).click();
        await gallery.getByRole("radio", { name: "Calendar", exact: true }).click();
        await field("Start date").selectOption("ir1");
        await field("Entry title").selectOption("CUSTOMER");
        await field("Category").selectOption("STATUS");
        const calendarQuery = (await waitForQuery(page, apply)).request().postDataJSON();
        const calendarTable = calendarQuery.activeTable;
        const calendar = calendarQuery.tables[calendarTable].composables.find(c => c.kind === "calendar");
        expect(calendar).toMatchObject({ start: "ir1", title: "CUSTOMER", category: "STATUS" });
        await expect(builder).toBeHidden();
        await expect(page.getByRole("region", { name: "Calendar", exact: true })).toBeVisible();

        await clickAction(page, "Report", "Save As…");
        const save = page.getByRole("dialog");
        await save.getByPlaceholder("Saved report name").fill("builder-" + randomUUID());
        const saving = page.waitForResponse(r => r.request().method() === "POST" && r.url().endsWith("/saved"));
        await save.getByRole("button", { name: "Save", exact: true }).click();
        const response = await saving;
        expect(response.status()).toBe(201);
        saved = await response.json();

        await page.reload();
        await expect(page.getByRole("table")).toBeVisible();
        const { result } = await (await loadSavedState(page, saved)).json();
        expect(result.document.activeTable).toBe(calendarTable);
        expect(result.document.tables[calendarTable].composables).toContainEqual(expect.objectContaining(calendar));
        expect(result.document.tables[chartTable].composables).toContainEqual(expect.objectContaining(chart));
        await expect(page.getByRole("region", { name: "Calendar", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Chart", exact: true }).click();
        await expect(gallery.getByRole("radio", { name: "Line", exact: true })).toBeChecked();
        await waitForQuery(page, apply);
        await expect(builder).toBeHidden();
        await expect(page.getByRole("img", { name: /Line chart/ })).toBeVisible();
    } finally {
        await deleteSavedState(request, saved);
        await deleteSavedState(request, base);
    }
});

test("builds a series chart and shows the count for each label and series in its data table", async ({ page, request }) => {
    const base = await createSavedState(request, {
        activeTable: "orders", tables: { orders: { from: "definition", composables: [] } },
    }, "series-grid");
    try {
        await openWorkbench(page);
        await loadSavedState(page, base);
        await page.getByRole("button", { name: "Chart", exact: true }).click();
        const editor = page.getByRole("dialog", { name: "Visualize" });
        await editor.getByRole("radio", { name: "Line", exact: true }).click();
        await editor.getByRole("combobox", { name: "Label", exact: true }).selectOption("STATUS");
        await editor.getByRole("combobox", { name: "Series", exact: true }).selectOption("REGION");
        const response = await waitForQuery(page, () => editor.getByRole("button", { name: "Apply", exact: true }).click());
        await expect(editor).toBeHidden();
        const result = await response.json();
        const chart = result.document.tables[result.document.activeTable].composables.find(c => c.kind === "chart");
        expect(chart).toMatchObject({ type: "line", label: "STATUS", series: "REGION", values: [{ fn: "count" }] });

        await page.getByText("View chart data", { exact: true }).click();
        const table = page.getByRole("table");
        const regions = [...new Set(result.rows.map(row => row.REGION))].sort();
        const statuses = new Set(result.rows.map(row => row.STATUS));
        expect(regions.length).toBeGreaterThan(1);
        await expect(table.getByRole("columnheader")).toHaveText(["Status", ...regions]);
        await expect(table.getByRole("row")).toHaveCount(statuses.size + 1);
        for (const row of result.rows) {
            const cells = table.getByRole("row").filter({ has: page.getByText(row.STATUS, { exact: true }) }).locator("th,td");
            await expect(cells.nth(regions.indexOf(row.REGION) + 1)).toHaveText(String(row[chart.values[0].id]));
        }
    } finally {
        await deleteSavedState(request, base);
    }
});

test("previews and applies KPI tiles without requesting the chart bundle", async ({ page, request }) => {
    const base = await createSavedState(request, reportBase(), "kpi-grid");
    const chartRequests = [];
    page.on("request", req => { if (new URL(req.url()).pathname.endsWith("/ir-chart.js")) chartRequests.push(req.url()); });
    try {
        await openWorkbench(page);
        await loadSavedState(page, base);
        await page.getByRole("button", { name: "Chart", exact: true }).click();
        const editor = page.getByRole("dialog", { name: "Visualize" });
        await editor.getByRole("radio", { name: "KPI tiles" }).click();
        await editor.getByRole("button", { name: "Add value" }).click();
        const second = editor.getByRole("group", { name: "Value 2" });
        await second.getByRole("combobox", { name: "Column", exact: true }).selectOption("AMOUNT");
        await second.getByRole("combobox", { name: "Function", exact: true }).selectOption("sum");
        const preview = editor.getByRole("region", { name: "Preview" });
        await expect(preview.getByRole("status")).toHaveText("2 tiles");
        await expect(preview.locator("dt")).toHaveText(["Count", "Sum of Amount"]);
        const response = await waitForQuery(page, () => editor.getByRole("button", { name: "Apply", exact: true }).click());
        await expect(editor).toBeHidden();
        const result = await response.json();
        const metrics = result.document.tables[result.document.activeTable].composables.find(item => item.type === "kpi").values;
        expect(metrics).toMatchObject([{ fn: "count" }, { col: "AMOUNT", fn: "sum" }]);
        const report = page.locator("interactive-report");
        await expect(report.locator("dl dt")).toHaveText(["Count", "Sum of Amount"]);
        await expect(report.locator("dl dd").first()).toHaveText(String(result.rows[0][metrics[0].id]));
        expect(chartRequests).toEqual([]);
    } finally {
        await deleteSavedState(request, base);
    }
});

function reportBase() {
    return { activeTable: "orders", tables: { orders: { from: "definition", composables: [
        { kind: "filter", filters: [{ expr: "ORDER_ID <= 8" }] },
    ] } } };
}

test("builds scatter and bubble plots with numeric coordinates and an accessible data table", async ({ page, request }) => {
    const base = await createSavedState(request, reportBase(), "point-grid");
    try {
        await openWorkbench(page);
        await loadSavedState(page, base);
        const report = page.locator("interactive-report");
        const editor = report.getByRole("dialog", { name: "Visualize" });
        for (const type of ["Scatter", "Bubble"]) {
            await report.getByRole("button", { name: "Chart", exact: true }).click();
            await editor.getByRole("radio", { name: type, exact: true }).click();
            const role = name => editor.getByRole("group", { name, exact: true }).getByRole("combobox", { name: "Column", exact: true });
            await role("X").selectOption("ORDER_ID");
            await role("Y").selectOption("AMOUNT");
            if (type === "Bubble") await role("Size").selectOption("AMOUNT");
            const response = await waitForQuery(page, () => editor.getByRole("button", { name: "Apply", exact: true }).click());
            await expect(editor).toBeHidden();
            const result = await response.json();
            const shape = result.document.tables[result.document.activeTable].composables.find(item => item.kind === "chart");
            expect(shape.type).toBe(type.toLowerCase());
            expect(shape.values.map(metric => metric.col)).toEqual(type === "Bubble" ? ["ORDER_ID", "AMOUNT", "AMOUNT"] : ["ORDER_ID", "AMOUNT"]);
            await expect(report.getByRole("img", { name: new RegExp(type, "i") })).toBeVisible();
            await report.getByText("View chart data", { exact: true }).click();
            const headers = report.getByRole("table").getByRole("columnheader");
            await expect(headers.first()).toHaveText(/X.*Order Id/i);
            await expect(headers.nth(1)).toHaveText(/Y.*Amount/i);
            if (type === "Bubble") await expect(headers.nth(2)).toHaveText(/Size.*Amount/i);
            await expect(report.getByRole("table").getByRole("row")).toHaveCount(result.rows.length + 1);
        }
    } finally {
        await deleteSavedState(request, base);
    }
});
