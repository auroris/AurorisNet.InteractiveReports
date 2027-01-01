import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { resolveLocale, translate } from "../../src/client/core/localization.js";
import { normalizeReportState } from "../../src/client/report/state.js";
import { defaultColumnHeading, terminalTableColumns } from "../../src/client/report/table.js";

test("locale resolution crosses a component shadow root and normalizes French variants", () => {
    const window = new Window({ url: "https://host.example/reports" });
    const host = window.document.createElement("interactive-report");
    host.setAttribute("lang", "fr");
    window.document.body.append(host);
    const child = host.attachShadow({ mode: "open" }).appendChild(window.document.createElement("button"));

    assert.equal(resolveLocale(child), "fr-CA");
    assert.equal(translate(child, "toolbar.search"), "Rechercher");
    assert.equal(resolveLocale("fr-FR"), "fr-CA");
    assert.equal(resolveLocale("de-DE"), "en", "unsupported explicit locales use the product fallback");
});

test("the nearest lang attribute wins over the page language", () => {
    const window = new Window({ url: "https://host.example/reports" });
    window.document.documentElement.lang = "en";
    const host = window.document.createElement("interactive-report");
    host.lang = "fr-CA";
    window.document.body.append(host);

    assert.equal(resolveLocale(host), "fr-CA");
    assert.equal(translate(host, "common.cancel"), "Annuler");
});

const french = {
    nodeType: 1, parentElement: null, getRootNode: () => null,
    getAttribute: name => name === "lang" ? "fr-CA" : null,
};
const labelsOf = (shape, schema, { labels, lang = french } = {}) => {
    const doc = normalizeReportState({
        activeTable: "view",
        tables: {
            base: {
                from: "definition",
                schema: [
                    { name: "VILLE", label: "Ville", type: "text" },
                    { name: "MONTANT", label: "Montant", type: "number" },
                ],
                composables: [{ kind: "labels", labels: { MONTANT: "Revenu" } }],
            },
            view: { from: "base", schema, composables: [shape, ...(labels ? [{ kind: "labels", labels }] : [])] },
        },
    }, 25);
    const w = Object.assign(Object.create(lang), { doc });
    return { w, headings: terminalTableColumns(w).map(column => column.label) };
};
const sum = { id: "ir1", col: "MONTANT", fn: "sum" }, distinct = { id: "ir2", col: "MONTANT", fn: "countDistinct" };

test("generated headings of a French group, chart and pivot are French", () => {
    const grouped = [
        { name: "VILLE", label: "Ville", type: "text" },
        { name: "__count", label: "Count", type: "number" },
        { name: "ir1", label: "sum(Montant)", type: "number" },
        { name: "ir2", label: "countDistinct(Montant)", type: "number" },
    ];
    const group = { kind: "group", by: ["VILLE"], values: [sum, distinct] };
    assert.deepEqual(labelsOf(group, grouped).headings, ["Ville", "Nombre", "Somme de Revenu", "Nombre distinct de Revenu"]);
    assert.deepEqual(labelsOf(group, grouped, { lang: {} }).headings, ["Ville", "Count", "sum(Revenu)", "countDistinct(Revenu)"],
        "English keeps the headings that downloads have");

    assert.deepEqual(labelsOf(group, grouped, { labels: { __count: "Clients" } }).headings[1], "Clients", "a renamed column keeps its name");
    const cleared = labelsOf(group, grouped, { labels: {} });
    assert.deepEqual(cleared.headings, ["Ville", "Nombre", "Somme de Montant", "Nombre distinct de Montant"],
        "an empty label map returns to the neutral headings, in French all the same");
    assert.equal(defaultColumnHeading(cleared.w, "IR1"), "Somme de Montant");
    assert.equal(defaultColumnHeading(cleared.w, "VILLE"), "Ville");
    assert.equal(defaultColumnHeading(cleared.w, "absent"), undefined);

    assert.deepEqual(labelsOf({ kind: "chart", type: "bar", label: "VILLE", values: [{ id: "ir1", fn: "count" }] },
        [{ name: "VILLE", label: "Ville", type: "text" }, { name: "ir1", label: "Count", type: "number" }]).headings, ["Ville", "Nombre"]);

    const pivot = values => ({ kind: "pivot", rows: ["VILLE"], cols: ["VILLE"], values });
    assert.deepEqual(labelsOf(pivot([sum, distinct]), [
        { name: "a", label: "Halifax · sum(Montant)", type: "number", pivotMetricId: "ir1" },
        { name: "b", label: "(blank) · countDistinct(Montant)", type: "number", pivotMetricId: "ir2" },
    ]).headings, ["Halifax · Somme de Revenu", "(vide) · Nombre distinct de Revenu"]);
    assert.deepEqual(labelsOf(pivot([]), [{ name: "a", label: "(blank)", type: "number", pivotMetricId: "__count" }]).headings, ["(vide)"]);
});

test("the range of a result agrees in number with its total", () => {
    const range = (locale, unit, count) => translate(locale, `pagination.range${unit}`, { start: "1", end: String(count), total: String(count), count });
    assert.equal(range("en", "Rows", 1), "1 – 1 of 1 row");
    assert.equal(range("en", "Groups", 1), "1 – 1 of 1 group");
    assert.equal(range("en", "Points", 2), "1 – 2 of 2 points");
    assert.equal(range("fr-CA", "Rows", 1), "1 à 1 sur 1 ligne");
    assert.equal(range("fr-CA", "Groups", 1), "1 à 1 sur 1 groupe");
    assert.equal(range("fr-CA", "Rows", 50), "1 à 50 sur 50 lignes");
});
