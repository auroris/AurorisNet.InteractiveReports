import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";

const window = new Window({ url: "https://host.example/reports/orders" });
Object.assign(globalThis, {
    window,
    document: window.document,
    Node: window.Node,
    HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot,
    requestAnimationFrame: callback => setTimeout(callback, 0),
});

const { closeDialogsOwnedBy, confirmDialog, openDialog } = await import("../../src/client/core/dialog.js");
const { popupMenu, closePopups } = await import("../../src/client/core/menu.js");

// Escape reaches the dialog through a document-level capture listener, as in a browser.
const escape = target => {
    const event = new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, composed: true });
    target.dispatchEvent(event);
    return event;
};
const dialogOpen = () => Boolean(document.querySelector(".ir-dialog"));

// A modeless editor such as Filter: the user keeps working in the report and its menus while
// it is open, so Escape must go to whatever actually has focus.
function openModeless() {
    return openDialog({
        title: "Filter",
        build: body => body.append(Object.assign(document.createElement("input"), { id: "filter-text" })),
        onApply: () => true,
    });
}

test.afterEach(() => {
    closePopups();
    document.body.replaceChildren();
});

test("Escape inside a modeless dialog closes it", () => {
    openModeless();
    assert.equal(dialogOpen(), true);

    const event = escape(document.getElementById("filter-text"));
    assert.equal(event.defaultPrevented, true, "the dialog consumes its own Escape");
    assert.equal(dialogOpen(), false);
});

test("Escape inside an open menu closes the menu and leaves the modeless dialog open", () => {
    openModeless();
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const menu = popupMenu(anchor, [{ label: "Columns…", onPick: () => {} }]);

    escape(menu.querySelector(".ir-menu-item"));
    assert.equal(document.querySelector(".ir-popup"), null, "the menu handles its own Escape");
    assert.equal(dialogOpen(), true, "the dialog is not the thing being dismissed");
});

test("Escape pressed in the host page is not swallowed by a modeless dialog", () => {
    openModeless();
    const hostField = document.createElement("input");
    document.body.append(hostField);

    const event = escape(hostField);
    assert.equal(event.defaultPrevented, false, "the host keeps its key");
    assert.equal(dialogOpen(), true);
});

// The primary button submits the dialog's form, as Enter does in one of its fields.
const submit = () => document.querySelector(".ir-dialog form")
    .dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
const footerDisabled = () => [...document.querySelectorAll(".ir-dialog-footer button")].map(button => button.disabled);
// An apply callback settles through promise reactions; one timer turn runs after all of them.
const applied = () => new Promise(resolve => setTimeout(resolve, 0));

test("an apply that returns false keeps the window open, and one that fails shows its messages and trace reference", async () => {
    let outcome = () => false;
    openDialog({
        title: "Filter",
        build: body => body.append(document.createElement("input")),
        onApply: () => outcome(),
    });
    const errorBox = document.querySelector(".ir-dialog-error");

    submit();
    await applied();
    assert.equal(dialogOpen(), true, "false means the editor is not finished");
    assert.equal(errorBox.hidden, true);
    assert.deepEqual(footerDisabled(), [false, false]);

    outcome = () => {
        throw Object.assign(new Error("not shown"), {
            error: { title: "Report state failed validation", description: "Unknown column X\nBad expression" },
            traceId: "00-abc-01",
        });
    };
    submit();
    await applied();
    assert.equal(dialogOpen(), true, "a failed apply leaves the editor open for a correction");
    assert.equal(errorBox.hidden, false);
    assert.deepEqual([...errorBox.children].map(line => line.textContent),
        ["Report state failed validation", "Unknown column X", "Bad expression", "Reference: 00-abc-01"]);
    assert.deepEqual(footerDisabled(), [false, false], "the buttons work again after a failure");

    outcome = () => Promise.reject(new Error("Enter a name"));
    submit();
    await applied();
    assert.deepEqual([...errorBox.children].map(line => line.textContent), ["Enter a name"],
        "each attempt replaces the previous error");

    outcome = () => undefined;
    submit();
    await applied();
    assert.equal(dialogOpen(), false, "any other result closes the window");
});

test("a second submit while an apply is pending is ignored, and the footer is inert until it settles", async () => {
    const pending = [];
    openDialog({
        title: "Save Report As",
        build: body => body.append(document.createElement("input")),
        onApply: () => new Promise(resolve => pending.push(resolve)),
    });

    submit();
    assert.deepEqual(footerDisabled(), [true, true]);
    submit();
    submit();
    assert.equal(pending.length, 1, "one save, however often the button is pressed");

    pending[0](false);
    await applied();
    assert.deepEqual(footerDisabled(), [false, false]);
    assert.equal(dialogOpen(), true);

    submit();
    assert.equal(pending.length, 2, "a settled apply can be tried again");
    pending[1]();
    await applied();
    assert.equal(dialogOpen(), false);
});

test("a confirmation answers true on its button and false on Cancel, Escape and its owner's disposal", async () => {
    const owner = document.createElement("section");
    document.body.append(owner);
    const modal = () => document.querySelector("dialog.ir-dialog-modal");
    const ask = () => confirmDialog(owner, "Delete Saved Report", "Delete “Quarterly”? This cannot be undone.");

    let answer = ask();
    assert.equal(modal().querySelector(".ir-confirm-text").textContent, "Delete “Quarterly”? This cannot be undone.");
    assert.equal(modal().querySelector(".ir-dialog-title-text").textContent, "Delete Saved Report");
    assert.equal(modal().querySelector(".ir-btn-primary").textContent, "Delete");
    assert.equal(modal().querySelector(".ir-btn-primary").classList.contains("ir-btn-danger"), true);
    submit();
    assert.equal(await answer, true);
    assert.equal(Boolean(modal()), false);

    answer = ask();
    modal().querySelector(".ir-dialog-footer .ir-btn:not(.ir-btn-primary)").click();
    assert.equal(await answer, false, "Cancel declines");

    answer = ask();
    modal().querySelector(".ir-dialog-x").click();
    assert.equal(await answer, false, "the close button declines");

    answer = ask();
    assert.equal(escape(modal()).defaultPrevented, true);
    assert.equal(await answer, false, "Escape declines");

    answer = ask();
    closeDialogsOwnedBy(owner);
    assert.equal(await answer, false, "a report removed from the page declines for the reader");
    assert.equal(Boolean(modal()), false);

    answer = confirmDialog(owner, "Replace Saved Report", "Replace \"Quarterly\"?", "Replace");
    assert.equal(modal().querySelector(".ir-btn-primary").textContent, "Replace");
    submit();
    assert.equal(await answer, true);
});

test("Escape closes only the window on top, and focusing a lower window brings it to the top", () => {
    const field = id => Object.assign(document.createElement("input"), { id });
    const open = (title, id) => openDialog({ title, build: body => body.append(field(id)), onApply: () => true });
    const titles = () => [...document.querySelectorAll(".ir-dialog-title-text")].map(title => title.textContent);

    open("Filter", "filter-text");
    open("Sort", "sort-column");
    escape(document.getElementById("sort-column"));
    assert.deepEqual(titles(), ["Filter"], "the window opened last closes first");

    open("Sort", "sort-column");
    escape(document.getElementById("filter-text"));
    assert.deepEqual(titles(), ["Filter", "Sort"], "only the window on top answers Escape");

    document.getElementById("filter-text").dispatchEvent(new window.Event("focusin", { bubbles: true }));
    escape(document.getElementById("filter-text"));
    assert.deepEqual(titles(), ["Sort"], "the focused window is the one Escape closes");
});
