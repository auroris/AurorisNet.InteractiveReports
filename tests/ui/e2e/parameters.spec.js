import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { clickAction, visibleGridRows, waitForLoad, waitForQuery } from "./support.js";

async function openPeriodReport(page, language = "en") {
    await page.goto("/isolation.html");
    const schema = page.waitForResponse(response => new URL(response.url()).pathname === "/api/reports/ordersByPeriod/schema");
    const load = await waitForLoad(page, () => page.locator("interactive-report").evaluate(async (element, lang) => {
        element.setAttribute("lang", lang);
        element.setAttribute("report", "ordersByPeriod");
        await import("/api/reports/ui/ir.js");
    }, language));
    return { schema: await (await schema).json(), result: (await load.json()).result };
}

test("edits stay pending until Apply, then the Workbench shows matching orders and their cutoff", async ({ page }) => {
    const { schema, result: initial } = await openPeriodReport(page);
    const bar = page.getByRole("group", { name: "Report parameters", exact: true });
    const from = bar.getByLabel("From", { exact: true });
    const to = bar.getByLabel("To", { exact: true });
    const region = bar.getByRole("combobox", { name: "Region", exact: true });
    const initialPeriod = schema.parameters.find(parameter => parameter.name === "period").default;
    await expect(from).toHaveValue(initialPeriod.from);
    await expect(to).toHaveValue(initialPeriod.to);
    await expect(region.getByRole("option").first()).toHaveAttribute("value", "");

    const queries = [];
    page.on("request", request => {
        if (request.method() === "POST" && new URL(request.url()).pathname === "/api/reports/ordersByPeriod/query")
            queries.push(request.postDataJSON());
    });
    // The sample seeds January 2025 through July 2026. Rolling defaults can legitimately have no rows.
    const period = { from: "2025-02-01", to: "2025-02-28" };
    await from.fill(period.from);
    await to.fill(period.to);
    await region.selectOption("NORTH");
    await expect(bar.getByRole("status")).toContainText(/changed.*Apply/i);
    await expect(visibleGridRows(page)).toHaveCount(initial.rows.length);
    expect(queries).toEqual([]);

    const response = await waitForQuery(page, () => bar.getByRole("button", { name: "Apply", exact: true }).click());
    const parameters = { period, region: "NORTH" };
    expect(queries).toHaveLength(1);
    expect(queries[0].parameters).toEqual(parameters);
    expect(queries[0]).not.toHaveProperty("asOf");
    const result = await response.json();
    expect(result.document.parameters).toEqual(parameters);
    expect(result.rows.length).toBeGreaterThan(0);
    const rows = visibleGridRows(page);
    await expect(rows).toHaveCount(result.rows.length);
    for (const [index, order] of result.rows.entries()) {
        expect(order.REGION).toBe("NORTH");
        expect(order.ORDER_DATE.slice(0, 10)).toMatch(/^2025-02-\d\d$/);
        await expect(rows.nth(index).getByRole("cell", { name: String(order.ORDER_ID), exact: true })).toBeVisible();
        await expect(rows.nth(index).getByRole("cell", { name: order.REGION, exact: true })).toBeVisible();
    }
    const cutoff = await page.evaluate(({ asOf, timeZone }) => new Intl.DateTimeFormat("en", {
        dateStyle: "medium", timeStyle: "short", timeZone,
    }).format(new Date(asOf)), { asOf: result.document.asOf, timeZone: schema.timeZone });
    await expect(bar.getByText(`Data through ${cutoff} (${schema.timeZone})`, { exact: true })).toBeVisible();
    await expect(bar.getByRole("status")).not.toContainText(/changed/i);

    const reset = await waitForQuery(page, () => bar.getByRole("button", { name: "Reset", exact: true }).click());
    expect(reset.request().postDataJSON().parameters).toEqual({ period: initialPeriod, region: null });
    await expect(from).toHaveValue(initialPeriod.from);
    await expect(to).toHaveValue(initialPeriod.to);
    await expect(region).toHaveValue("");
});

test("French period presets use the report date and Enter applies the edited dates", async ({ page }) => {
    const { schema } = await openPeriodReport(page, "fr-CA");
    const bar = page.getByRole("group", { name: "Paramètres du rapport", exact: true });
    const from = bar.getByLabel("Du", { exact: true });
    const to = bar.getByLabel("Au", { exact: true });
    const month = new Date(schema.today + "T00:00:00Z");
    const quarterStart = Date.UTC(month.getUTCFullYear(), Math.floor(month.getUTCMonth() / 3) * 3, 1);
    const previous = new Date(quarterStart);
    previous.setUTCMonth(previous.getUTCMonth() - 3);
    const period = { from: previous.toISOString().slice(0, 10), to: new Date(quarterStart - 86400000).toISOString().slice(0, 10) };
    const preset = await waitForQuery(page, () => bar.getByRole("button", { name: "Le trimestre dernier", exact: true }).click());
    expect(preset.request().postDataJSON().parameters.period).toEqual(period);
    await expect(from).toHaveValue(period.from);
    await expect(to).toHaveValue(period.to);
    await expect(bar.getByText(/Données en date du .*\(America\/Edmonton\)/)).toBeVisible();

    await from.fill("2025-01-13");
    await to.fill("2025-01-12");
    await to.press("Enter");
    await expect(bar.getByRole("alert")).toContainText("la date de fin");
    await expect(to).toBeFocused();
    await from.fill("2025-01-10");
    const applied = await waitForQuery(page, () => to.press("Enter"));
    expect(applied.request().postDataJSON().parameters.period).toEqual({ from: "2025-01-10", to: "2025-01-12" });
    expect(applied.request().postDataJSON()).not.toHaveProperty("asOf");
});

test("decimal digits survive hydration, editing, document copies, saving and CSV export", async ({ page, request }) => {
    const report = page.locator("interactive-report");
    await page.goto("/isolation.html");
    await waitForLoad(page, () => report.evaluate(async el => {
        el.setAttribute("report", "decimalTest");
        await import("/api/reports/ui/ir.js");
    }));
    const amount = page.getByRole("spinbutton", { name: "Amount" });
    await expect(amount).toHaveValue("9007199254740993");

    const exact = "9007199254740993.125";
    const wire = '"amount":' + exact;
    await amount.fill(exact);
    const applied = await waitForQuery(page, () => amount.press("Enter"));
    expect(applied.request().postData()).toContain(wire);
    expect(await applied.text()).toContain(wire);
    await expect(amount).toHaveValue(exact);

    const resubmitted = await waitForQuery(page, () => report.evaluate(el =>
        el.submitReportDocument(el.getReportDocument()).then(() => undefined)));
    expect(resubmitted.request().postData()).toContain(wire);
    const download = page.waitForResponse(r => r.url().endsWith("/api/download/decimalTest/csv"));
    await report.evaluate(el => el.getExport("csv").then(() => undefined));
    const csv = await download;
    expect(csv.ok()).toBe(true);
    expect(csv.request().postData()).toContain(wire);

    let id;
    try {
        await clickAction(page, "Report", "Save As…");
        const dialog = page.getByRole("dialog");
        await dialog.getByPlaceholder("Saved report name").fill("decimal-" + randomUUID());
        const saved = page.waitForResponse(r => r.url().endsWith("/decimalTest/saved") && r.request().method() === "POST");
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        const created = await saved;
        expect(created.status()).toBe(201);
        id = (await created.json()).id;
        expect(created.request().postData()).toContain(wire);
        const stored = await request.get(`/api/reports/admin/saved/${id}/document`);
        expect(stored.ok()).toBe(true);
        expect(await stored.text()).toMatch(/"amount":\s*9007199254740993\.125(?=[,}\s])/);
        const reopened = await request.get(`/api/reports/decimalTest/${id}`);
        expect(await reopened.text()).toContain(wire);
    } finally {
        if (id) await request.delete(`/api/reports/${id}`);
    }
});
