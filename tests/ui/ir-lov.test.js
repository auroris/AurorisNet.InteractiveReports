import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { translate } from "../../src/client/core/localization.js";
import { closePopups } from "../../src/client/core/menu.js";
import { filterDialog } from "../../src/client/report/dialogs/rules.js";
import { lovDialog, valueFilterExpression } from "../../src/client/report/lov.js";
import { openHeaderMenu } from "../../src/client/report/menus.js";
import { openSearchScopeMenu } from "../../src/client/report/search.js";
import { reportState } from "./report-state-fixture.js";

test("LOV selections become portable complete filter expressions", () => {
    assert.equal(
        valueFilterExpression({ name: "STATUS", type: "text" }, "Director's Cut"),
        "LOWER(STATUS) = LOWER('Director''s Cut')");
    assert.equal(
        valueFilterExpression({ name: "TOTAL VALUE", type: "number" }, "9007199254740993.25"),
        "`TOTAL VALUE` = 9007199254740993.25");
    assert.equal(
        valueFilterExpression({ name: "ACTIVE", type: "bool" }, false),
        "NOT ACTIVE");
    assert.equal(
        valueFilterExpression({ name: "ORDER_DATE", type: "date" }, "2026-08-31T14:30:00"),
        "DATE_TRUNC('DAY', ORDER_DATE) = TO_DATE('2026-08-31')");
    assert.equal(
        valueFilterExpression({ name: "NOTES", type: "text" }, null),
        "NOTES IS NULL");
    assert.equal(
        valueFilterExpression({ name: "STATUS", type: "text" }, "not in the list", { typed: true }),
        "LOWER(STATUS) = LOWER('not in the list')");
    assert.equal(
        valueFilterExpression({ name: "CUSTOMER", type: "text" }, "Ac*Corp", { typed: true }),
        "WILDCARD_MATCH(CUSTOMER, 'Ac*Corp')");
    assert.equal(
        valueFilterExpression({ name: "CUSTOMER", type: "text" }, "Ac\\*Corp", { typed: true }),
        "LOWER(CUSTOMER) = LOWER('Ac*Corp')");
    assert.equal(
        valueFilterExpression({ name: "CUSTOMER", type: "text" }, "Ac*Corp"),
        "LOWER(CUSTOMER) = LOWER('Ac*Corp')");
    assert.equal(
        valueFilterExpression({ name: "AMOUNT", type: "number" }, "not a number", { typed: true }),
        "1 = 0");
});

test("typed values that cannot match become an empty filter, and picked values that cannot be expressed throw", () => {
    const flag = { name: "ACTIVE", type: "bool" };
    assert.equal(valueFilterExpression(flag, true), "ACTIVE");
    assert.equal(valueFilterExpression(flag, "yes", { typed: true }), "ACTIVE");
    assert.equal(valueFilterExpression(flag, "ON", { typed: true }), "ACTIVE");
    assert.equal(valueFilterExpression(flag, "off", { typed: true }), "NOT ACTIVE");
    assert.equal(valueFilterExpression(flag, 0), "NOT ACTIVE");
    assert.equal(valueFilterExpression(flag, "maybe", { typed: true }), "1 = 0");
    assert.throws(() => valueFilterExpression(flag, "maybe"), { name: "TypeError", message: /portable report boolean/ });

    const date = { name: "ORDER_DATE", type: "date" };
    assert.equal(valueFilterExpression(date, "tomorrow", { typed: true }), "1 = 0");
    assert.throws(() => valueFilterExpression(date, "tomorrow"), { name: "TypeError", message: /ISO report date/ });

    const amount = { name: "AMOUNT", type: "number" };
    assert.equal(valueFilterExpression(amount, "1e3", { typed: true }), "AMOUNT = 1000");
    assert.equal(valueFilterExpression(amount, 0.5), "AMOUNT = 0.5");
    assert.throws(() => valueFilterExpression(amount, "twelve"), { name: "TypeError", message: /portable report number/ });

    const payload = { name: "PAYLOAD", type: "other" };
    assert.equal(valueFilterExpression(payload, "x", { typed: true }), "1 = 0");
    assert.throws(() => valueFilterExpression(payload, "x"), { name: "TypeError", message: /does not support a portable filter/ });
    assert.equal(valueFilterExpression(payload, null), "PAYLOAD IS NULL", "a null needs no literal, whatever the column holds");
});

test("LOV filters quote a column name that cannot stand bare in an expression", () => {
    assert.equal(valueFilterExpression({ name: "a`b", type: "text" }, undefined), "`a``b` IS NULL");
    assert.equal(valueFilterExpression({ name: "END", type: "bool" }, false), "NOT `END`");
    assert.equal(valueFilterExpression({ name: "1ST", type: "date" }, "2026-08-31"),
        "DATE_TRUNC('DAY', `1ST`) = TO_DATE('2026-08-31')");
});

test("LOV search debounces edits and ignores superseded responses and work after close", async t => {
    const win = new Window({ url: "https://host.example/report" });
    Object.assign(globalThis, { window: win, document: win.document, Node: win.Node, ShadowRoot: win.ShadowRoot });
    const host = document.body.appendChild(document.createElement("div"));
    const shadowRoot = host.attachShadow({ mode: "open" });
    const column = { name: "STATUS", label: "Status", type: "text" };
    const doc = reportState();
    const calls = [];
    const w = { shadowRoot, doc, schema: { columns: [column] }, t: key => key, serialize: () => doc,
        getListOfValues: options => new Promise(resolve => calls.push({ ...options, resolve })) };
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const dialog = lovDialog(w, column, { onPick: () => {} });
    t.after(() => dialog.close());
    const search = dialog.body.querySelector('input[type="search"]');
    assert.equal(shadowRoot.activeElement, search);
    assert.equal(calls.length, 1);

    const type = text => {
        search.value = text;
        search.dispatchEvent(new win.Event("input", { bubbles: true }));
    };
    type("o");
    t.mock.timers.tick(100);
    type("open");
    t.mock.timers.tick(199);
    assert.equal(calls.length, 1);
    t.mock.timers.tick(1);
    assert.equal(calls[0].signal.aborted, true);
    assert.equal(calls[1].search, "open");
    calls[1].resolve({ items: ["Open"], truncated: true });
    calls[0].resolve({ items: ["Closed"] });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([...dialog.body.querySelectorAll('[role="option"]')].map(item => item.textContent), ["Open"]);
    assert.equal(dialog.body.querySelector('[aria-live="polite"]').textContent, "lov.truncated");

    type("closed");
    t.mock.timers.tick(200);
    type("pending");
    dialog.close();
    assert.equal(calls[2].signal.aborted, true);
    t.mock.timers.tick(200);
    assert.equal(calls.length, 3);
    calls[2].resolve({ items: ["Closed"] });
    assert.equal(shadowRoot.querySelector('[role="dialog"]'), null);
});

test("a calculated column can be searched and picked from, and a column without writable values is not offered", t => {
    const win = new Window({ url: "https://host.example/report" });
    Object.assign(globalThis, { window: win, document: win.document, Node: win.Node, ShadowRoot: win.ShadowRoot });
    const shadowRoot = document.body.appendChild(document.createElement("div")).attachShadow({ mode: "open" });
    // COALESCE(...) on SQLite: the server reports the type it treats the column as.
    const columns = [{ name: "AUTHOR", label: "Author", type: "text" }, { name: "PHOTO", label: "Photo", type: "other" }];
    const w = { shadowRoot, doc: reportState(), schema: { columns, features: ["filter"] }, els: {},
        t: (key, values) => translate("en", key, values) };
    shadowRoot.innerHTML = "<table><thead><tr><th><button></button></th></tr></thead></table>";
    const anchor = shadowRoot.querySelector("button");
    const offered = open => {
        open();
        const labels = [...shadowRoot.querySelectorAll(".ir-menu-label")].map(label => label.textContent);
        closePopups();
        return labels;
    };
    assert.deepEqual(offered(() => openSearchScopeMenu(w, anchor)), ["All Text Columns", "Author"]);
    assert.deepEqual(offered(() => openHeaderMenu(w, "AUTHOR", anchor)), ["Filter by Value…", "Filter…"]);
    assert.deepEqual(offered(() => openHeaderMenu(w, "PHOTO", anchor)), ["Filter…"]);

    filterDialog(w, { col: "PHOTO" });
    const dialog = shadowRoot.querySelector('[role="dialog"]');
    t.after(() => dialog.querySelector(".ir-dialog-x").click());
    assert.deepEqual([...dialog.querySelectorAll("select option")].map(option => option.value), ["AUTHOR"]);
    assert.equal(dialog.querySelector("textarea").value, "PHOTO = ", "the column can still be used in an expression");
});
