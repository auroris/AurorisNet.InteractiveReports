import { expect, test } from "@playwright/test";
import { waitForQuery } from "./support.js";

test("configure a calendar, change periods by keyboard and open an overflow entry's edit link", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-02-17T12:00:00Z"));
    await page.goto("/isolation.html");
    await page.evaluate(async () => {
        const report = document.querySelector("interactive-report");
        report.setAttribute("report", "orders-managed");
        report.initialDocument = { activeTable: "base", tables: { base: { from: "definition", composables: [
            { kind: "compute", computed: [{ id: "ir1", label: "Event date", expr: "TO_DATE('2026-02-17')" }] },
            { kind: "filter", filters: [{ expr: "ORDER_ID <= 6" }] },
        ] } } };
        await import("/api/reports/ui/ir.js");
    });
    await expect(page.getByRole("table")).toBeVisible();
    const actions = page.getByRole("button", { name: "Actions", exact: true });
    await actions.click();
    await expect(page.getByRole("menuitem", { name: /^Sort/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Start date").selectOption("ir1");
    await dialog.getByLabel("Entry title").selectOption("CUSTOMER");
    await dialog.getByLabel("Category").selectOption("STATUS");
    const response = await waitForQuery(page, () => dialog.getByRole("button", { name: "Apply" }).click());
    expect(response.request().postDataJSON().range).toEqual({ from: "2026-02-01", to: "2026-03-01" });
    await actions.click();
    await expect(page.getByRole("menuitem", { name: /^Sort/ })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: /^Filter/ })).toBeVisible();
    await page.keyboard.press("Escape");
    const day = page.locator('[data-day="2026-02-17"]');
    await day.focus();
    await waitForQuery(page, () => day.press("PageDown"));
    const next = page.locator('[data-day="2026-03-17"]');
    await expect(next).toBeFocused();
    await waitForQuery(page, () => next.press("PageUp"));
    await expect(day).toBeFocused();
    await day.press("Enter");
    await expect(day.getByRole("link").first()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(day).toBeFocused();
    await day.getByRole("button", { name: "+3 more" }).click();
    const popup = page.getByRole("dialog", { name: "+3 more" });
    const link = popup.getByRole("link").first();
    await expect(link).toBeFocused();
    const href = await link.getAttribute("href");
    expect(href).toMatch(/^\/orders\/\d+\/edit$/);
    await link.click();
    await expect(page).toHaveURL(new RegExp(href + "$"));
});
