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
