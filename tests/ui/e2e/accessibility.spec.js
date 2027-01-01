import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { translate } from "../../../src/client/core/localization.js";
import { waitForQuery } from "./support.js";

// The checks WCAG 2.2 AA is built from. Axe's best-practice rules are about whole pages, which the host writes.
const standards = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

// Axe reads every element and its colours anew for each state, and one test visits up to fifteen.
test.setTimeout(120_000);

/** Runs axe over the element, its menus and its windows, and names what it was looking at when it fails. */
async function expectNoViolations(page, what, exceptRules = []) {
    const { violations } = await new AxeBuilder({ page }).include("interactive-report").withTags(standards)
        .disableRules(exceptRules).analyze();
    expect.soft(violations.map(({ id, help, nodes }) => ({
        id, help, nodes: nodes.slice(0, 5).map(({ target, any, all }) => [target.flat().join(" "), (any[0] ?? all[0])?.message ?? ""]),
    })), what).toEqual([]);
}

/** Opens one report in a language and theme, with controls named by the catalog the element itself uses. */
async function openReport(page, { lang, theme = "light", report = "orders" }) {
    await page.goto("/isolation.html");
    await page.evaluate(async ({ lang, theme, report }) => {
        const element = document.querySelector("interactive-report");
        element.setAttribute("lang", lang);
        element.setAttribute("theme", theme);
        element.setAttribute("report-title", "");
        element.setAttribute("report", report);
        await import("/api/reports/ui/ir.js");
    }, { lang, theme, report });
    await expect(page.getByRole("table")).toBeVisible();
    await expect(page.locator('interactive-report [part~="surface"]')).toHaveAttribute("aria-busy", "false");

    const t = (key, values) => translate(lang, key, values);
    return {
        t,
        check: what => expectNoViolations(page, `${what} (${lang}, ${theme})`),
        button: key => page.getByRole("button", { name: t(key), exact: true }),
        entry: key => page.getByRole("menuitem", { name: t(key), exact: true }),
        async actions(...keys) {
            await page.getByRole("button", { name: t("toolbar.actions"), exact: true }).click();
            for (const key of keys) await page.getByRole("menuitem", { name: t(key), exact: true }).click();
        },
        heading: name => page.getByRole("columnheader", { name, exact: true }).getByRole("button"),
    };
}

/** Opens a window, checks it, and closes it with its own close button. */
async function checkWindow(page, ui, what, open) {
    await open();
    const dialog = page.getByRole("dialog").last();
    await expect(dialog).toBeVisible();
    await ui.check(what);
    await dialog.getByRole("button", { name: ui.t("common.close"), exact: true }).first().click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
}

const settings = [{ lang: "en", theme: "light" }, { lang: "fr-CA", theme: "dark" }];

for (const setting of settings) {
    test(`the grid and its menus pass axe (${setting.lang}, ${setting.theme})`, async ({ page }) => {
        const ui = await openReport(page, setting);
        await ui.check("the grid as it loads");

        await ui.button("toolbar.chooseSearchColumn").click();
        await ui.check("the menu of search columns");
        await page.keyboard.press("Escape");
        await ui.actions();
        await page.getByRole("menuitem", { name: new RegExp("^" + ui.t("menu.pagination")) }).click();
        await ui.check("the Actions menu with the page sizes");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await ui.heading("Status").click();
        await ui.check("a heading's menu");
        await waitForQuery(page, () => ui.entry("break.title").click());

        await ui.heading("Region").click();
        await ui.entry("menu.filterByValue").click();
        const values = page.getByRole("listbox", { name: ui.t("lov.title", { column: "Region" }), exact: true });
        await expect(values).toBeVisible();
        await ui.check("the value picker");
        await waitForQuery(page, () => values.getByRole("option").first().click());

        await page.getByRole("searchbox", { name: ui.t("toolbar.search") }).fill("Acme");
        await waitForQuery(page, () => page.keyboard.press("Enter"));
        await ui.check("the grid with a search, a filter and a control break");
        await waitForQuery(page, () => page.locator('.ir-chip[data-kind="filter"]').getByRole("checkbox").uncheck());
        await ui.check("a filter that is switched off");

        await page.getByRole("searchbox", { name: ui.t("toolbar.search") }).fill("no such customer");
        await waitForQuery(page, () => page.keyboard.press("Enter"));
        await expect(page.getByRole("status").filter({ hasText: ui.t("grid.noData") })).toHaveCount(1);
        await ui.check("the empty grid");
    });

    test(`the windows of the Actions menu pass axe (${setting.lang}, ${setting.theme})`, async ({ page }) => {
        const ui = await openReport(page, setting);
        for (const key of ["menu.columns", "menu.columnSettings", "menu.filter", "menu.sort", "menu.controlBreak",
            "menu.highlight", "menu.aggregate", "menu.compute", "menu.groupBy", "menu.pivot"])
            await checkWindow(page, ui, ui.t(key), () => ui.actions(key));
        await checkWindow(page, ui, ui.t("menu.saveAs"), () => ui.actions("menu.report", "menu.saveAs"));
        await checkWindow(page, ui, ui.t("toolbar.help"), async () => {
            await ui.button("toolbar.help").click();
            await expect(page.getByRole("dialog").locator(".ir-help")).toBeVisible();
        });

        await ui.actions("menu.filter");
        const filter = page.getByRole("dialog", { name: ui.t("filter.addTitle"), exact: true });
        await filter.getByRole("textbox", { name: ui.t("expression.expression"), exact: true }).fill("AMOUNT >");
        await filter.getByRole("button", { name: ui.t("common.apply"), exact: true }).click();
        await expect(filter.getByRole("alert")).toContainText(
            setting.lang === "en" ? "unexpected end of expression" : "fin inattendue de l’expression");
        await expect(filter.getByRole("alert")).not.toContainText("composables");
        await ui.check("a window with an error");
        await filter.getByRole("button", { name: ui.t("common.cancel"), exact: true }).click();

        await ui.actions("menu.reset");
        await ui.check("the Reset confirmation");
    });

    test(`the other views pass axe (${setting.lang}, ${setting.theme})`, async ({ page }) => {
        const ui = await openReport(page, setting);
        await waitForQuery(page, () => ui.button("toolbar.groupBy").click());
        await expect(page.getByRole("columnheader").filter({ hasText: setting.lang === "en" ? "Count" : "Nombre" })).toBeVisible();
        await ui.check("the grouped view");
        await waitForQuery(page, () => ui.button("toolbar.pivot").click());
        await ui.check("the pivot");

        await ui.button("toolbar.chart").click();
        const builder = page.getByRole("dialog");
        await expect(builder.getByRole("status").filter({ hasText: /\d/ })).toBeVisible();
        await ui.check("the Visualize window");
        await waitForQuery(page, () => builder.getByRole("button", { name: ui.t("common.apply"), exact: true }).click());
        await page.getByText(ui.t("chart.viewData"), { exact: true }).click();
        await expect(page.getByRole("table")).toBeVisible();
        await ui.check("the chart with its data");
    });

    test(`the calendar passes axe (${setting.lang}, ${setting.theme})`, async ({ page }) => {
        await page.clock.setFixedTime(new Date("2026-02-17T12:00:00Z"));
        await page.goto("/isolation.html");
        await page.evaluate(() => {
            document.querySelector("interactive-report").initialDocument = { activeTable: "base", tables: { base: { from: "definition", composables: [
                { kind: "compute", computed: [{ id: "ir1", label: "Event date", expr: "TO_DATE('2026-02-17')" }] },
                { kind: "filter", filters: [{ expr: "ORDER_ID <= 6" }] },
                { kind: "calendar", start: "ir1", title: "CUSTOMER", category: "STATUS", layout: "month" },
            ] } } };
        });
        await page.evaluate(async ({ lang, theme }) => {
            const element = document.querySelector("interactive-report");
            for (const [name, value] of Object.entries({ lang, theme, report: "orders-managed", "report-title": "" }))
                element.setAttribute(name, value);
            await import("/api/reports/ui/ir.js");
        }, setting);
        const more = page.getByRole("button", { name: translate(setting.lang, "calendar.more", { count: 3 }) });
        await expect(more).toBeVisible();
        // A day is named by its full date. Axe compares that name with all the cell holds, entries included, and not
        // with the day number that a reader sees as its label.
        const check = what => expectNoViolations(page, what, ["label-content-name-mismatch"]);
        await check("the month");
        await more.click();
        await check("a day's entries");
    });
}
