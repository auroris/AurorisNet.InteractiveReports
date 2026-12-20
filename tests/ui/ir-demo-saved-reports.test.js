// The static demo's saved-report store stands in for the server's, so the demo's Save, Save As, Make default and
// Delete follow these rules and nothing else checks them without a WebAssembly build.

import assert from "node:assert/strict";
import test from "node:test";
import {
    DEMO_USER, DefaultReportRequiredError, EphemeralSavedReportStore, SavedReportTitleConflictError,
} from "../../src/demo/saved-reports.js";

const saved = new Date("2026-03-01T12:00:00Z");
const changed = new Date("2026-03-02T08:30:00Z");

test("a saved view belongs to the demo user and never stores a calendar period or cutoff", () => {
    const store = new EphemeralSavedReportStore();
    const state = { search: "west", range: { from: "2026-03-01", to: "2026-03-31" }, asOf: "2026-03-01T00:00:00Z" };
    const summary = store.save("orders", { title: "  Regional  ", state }, saved);
    assert.deepEqual(summary, {
        id: 1, reportName: "orders", title: "Regional", isGlobal: false, isDefault: false,
        owner: DEMO_USER, mine: true, isReadOnly: false, modifiedUtc: "2026-03-01T12:00:00.000Z",
    });
    assert.deepEqual(store.load("ORDERS", "1"), { summary, state: { search: "west" } },
        "the family matches in any case and the id may arrive as route text");
    state.search = "changed afterwards";
    store.load("orders", 1).state.search = "changed by the reader";
    assert.equal(store.load("orders", 1).state.search, "west", "stored documents are detached copies");

    const updated = store.update(1, { state: { search: "east", range: { from: "2026-04-01" }, asOf: "later" } }, changed);
    assert.equal(updated.modifiedUtc, "2026-03-02T08:30:00.000Z");
    assert.deepEqual(store.load("orders", 1).state, { search: "east" });

    assert.equal(store.load("invoices", 1), null, "a document is not readable through another family");
    assert.equal(store.load("orders", 99), null);
    assert.equal(store.update(99, { title: "x" }), null);
});

test("titles are unique within the visibility they compete in", () => {
    const store = new EphemeralSavedReportStore();
    store.save("orders", { title: "Regional", state: {} }, saved);
    assert.throws(() => store.save("orders", { title: "regional", state: {} }, saved), SavedReportTitleConflictError);
    assert.equal(store.save("orders", { title: "   ", state: {} }, saved).title, "Report 2",
        "a refused save uses up no id, and a blank title is numbered");

    assert.equal(store.save("orders", { title: "Regional", state: {}, isGlobal: true }, saved).id, 3,
        "a public title competes with public documents only");
    assert.throws(() => store.save("orders", { title: "REGIONAL", state: {}, isGlobal: true }, saved), SavedReportTitleConflictError);
    assert.equal(store.save("invoices", { title: "Regional", state: {} }, saved).id, 4, "families do not share titles");

    assert.throws(() => store.update(2, { title: "Regional" }, changed), SavedReportTitleConflictError);
    assert.equal(store.update(2, { title: "   " }, changed).title, "Report 2", "a blank rename keeps the title");
    assert.throws(() => store.update(1, { isGlobal: true }, changed), SavedReportTitleConflictError,
        "publishing a private document meets the public one of the same name");
    assert.equal(store.update(3, { title: "regional" }, changed).title, "regional", "a document does not compete with itself");
});

test("a family keeps one default: it is public, cannot be unset or deleted, and gives way only to a new one", () => {
    const store = new EphemeralSavedReportStore();
    store.save("orders", { title: "Alpha", state: {} }, saved);
    store.save("orders", { title: "Beta", state: {} }, saved);
    store.save("orders", { title: "Gamma", state: {}, isGlobal: true }, saved);

    const alpha = store.update(1, { isDefault: true }, changed);
    assert.equal(alpha.isDefault, true);
    assert.equal(alpha.isGlobal, true, "selecting a default publishes it");
    assert.equal(store.defaultReportIds.get("orders"), 1);
    assert.throws(() => store.update(1, { isDefault: false }, changed), DefaultReportRequiredError);
    assert.throws(() => store.delete(1), DefaultReportRequiredError);
    assert.equal(store.update(1, { isGlobal: false }, changed).isGlobal, true, "the default stays public");

    const beta = store.update(2, { isDefault: true }, changed);
    assert.equal(beta.isDefault, true);
    assert.equal(store.defaultReportIds.get("orders"), 2);
    assert.deepEqual(store.list("ORDERS").map(report => [report.title, report.isDefault, report.isGlobal]), [
        ["Beta", true, true],
        ["Alpha", false, true],
        ["Gamma", false, true],
    ], "the previous default becomes an ordinary public document; the default lists first");

    assert.equal(store.delete(1), true);
    assert.equal(store.delete(1), false);
    assert.equal(store.delete("3"), true);
    assert.deepEqual(store.list("orders").map(report => report.title), ["Beta"]);
});

test("the listing puts the default first, then public documents, then titles without regard to case", () => {
    const store = new EphemeralSavedReportStore();
    for (const [title, isGlobal] of [["zeta", false], ["Alpha", false], ["beta", true], ["Delta", true]])
        store.save("orders", { title, state: {}, isGlobal }, saved);
    store.save("invoices", { title: "Elsewhere", state: {} }, saved);
    store.update(1, { owner: "someone-else" }, changed);
    store.update(4, { isDefault: true }, changed);

    const listed = store.list("orders");
    assert.deepEqual(listed.map(report => report.title), ["Delta", "beta", "Alpha", "zeta"]);
    assert.deepEqual(listed.map(report => report.mine), [true, true, true, false], "a reassigned document is no longer the visitor's");
    assert.equal(listed.at(-1).owner, "someone-else");
    assert.deepEqual(store.list("unknown"), []);
});
