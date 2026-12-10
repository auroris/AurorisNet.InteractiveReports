import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { h } from "preact";
import { useLayoutEffect } from "preact/hooks";
import { Icon, mount, unmountAll, unmountWithin } from "../../src/client/core/preact-mount.js";
import { openDialog } from "../../src/client/core/dialog.js";

const window = new Window();
Object.assign(globalThis, { window, document: window.document, ShadowRoot: window.ShadowRoot });

function owner() {
    const host = document.createElement("div");
    host.attachShadow({ mode: "open" });
    document.body.append(host);
    return host;
}

function container(parent) {
    const div = document.createElement("div");
    parent.append(div);
    return div;
}

function WithCleanup({ clean }) {
    useLayoutEffect(() => clean, []);
    return h("span", null, "Mounted");
}

test.afterEach(() => document.body.replaceChildren());

test("a shadow container can be updated and unmounted", () => {
    const w = owner();
    const slot = container(w.shadowRoot);
    mount(w, slot, h("span", null, "Initial"));
    assert.equal(slot.textContent, "Initial");
    const initialNode = slot.firstElementChild;
    mount(w, slot, h("span", null, "Updated"));
    assert.equal(slot.firstElementChild, initialNode);
    assert.equal(slot.textContent, "Updated");
    const stop = mount(w, slot, h(Icon, { name: "search" }));
    assert.ok(slot.querySelector(".ir-icon svg"));
    stop();
    assert.equal(slot.childElementCount, 0);
});

test("light DOM cannot receive a Preact tree", () => {
    const w = owner();
    assert.throws(() => mount(w, w, h("span")), /shadow root/);
    assert.equal(w.childElementCount, 0);
});

test("a failed component reports the error and renders nothing", async () => {
    const w = owner();
    const slot = container(w.shadowRoot);
    const error = new Error("Broken component");
    const reported = [];
    w.showError = err => reported.push(err);
    mount(w, slot, h(() => { throw error; }));
    await Promise.resolve();
    assert.deepEqual(reported, [error]);
    assert.equal(slot.childElementCount, 0);
    mount(w, slot, h("span", null, "Recovered"));
    assert.equal(slot.textContent, "Recovered");
    assert.deepEqual(reported, [error]);
    unmountAll(w);
});

test("unmountWithin and unmountAll clean up only the owned roots", () => {
    const w = owner();
    const other = owner();
    const dialog = container(w.shadowRoot);
    const cleaned = [];
    for (const [name, widget, parent] of [
        ["dialog", w, dialog], ["sibling", w, w.shadowRoot], ["other", other, other.shadowRoot],
    ]) {
        mount(widget, container(parent), h(WithCleanup, { clean: () => cleaned.push(name) }));
    }
    unmountWithin(w, dialog);
    assert.deepEqual(cleaned, ["dialog"]);
    unmountAll(w);
    assert.deepEqual(cleaned, ["dialog", "sibling"]);
    unmountAll(other);
    assert.deepEqual(cleaned, ["dialog", "sibling", "other"]);
});

test("a dialog body can mount during build and releases its subtree on close", () => {
    const w = owner();
    let cleaned = 0;
    const dlg = openDialog({
        owner: w, title: "Editor",
        build: body => mount(w, body, h(WithCleanup, { clean: () => cleaned++ })),
    });
    assert.equal(dlg.body.textContent, "Mounted");
    dlg.close();
    assert.equal(cleaned, 1);
    assert.equal(w.shadowRoot.querySelector(".ir-dialog"), null);
});
