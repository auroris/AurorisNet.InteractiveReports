import assert from "node:assert/strict";
import test from "node:test";
import { draftFrom, fieldMessages, ready, shapeFrom, switchType, writeView } from "../../src/client/report/builder/draft.js";
import { nextTableId } from "../../src/client/report/state.js";
import { reportState } from "./report-state-fixture.js";

const columns = [{ name: "DATE", type: "date" }, { name: "AMOUNT", type: "number" }, { name: "TITLE", type: "text" }];
const original = { kind: "chart", type: "bar", orientation: "vertical", label: "date",
    values: [{ id: "ir7", col: "amount", fn: "Sum" }], bucket: "week", weekStart: "sunday",
    labelAxisTitle: "Period", sort: { by: "label", dir: "desc" } };

test("all gallery type switches retain applicable roles and restore hidden draft values", () => {
    const doc = reportState({}, original);
    const draft = { ...draftFrom("chart", original, columns), start: "DATE", title: "TITLE" };
    assert.equal(draft.type, "column");
    for (const from of ["bar", "column", "line", "area", "pie", "calendar"]) {
        for (const to of ["bar", "column", "line", "area", "pie", "calendar"]) {
            const before = switchType(draft, from);
            const after = switchType(before, to);
            const shape = shapeFrom(doc, after, original, columns);
            if (to === "calendar") assert.deepEqual(shape, { kind: "calendar", start: "DATE", title: "TITLE", layout: "month", weekStart: "sunday" });
            else {
                assert.equal(shape.type, to === "column" ? "bar" : to);
                assert.equal(shape.orientation, to === "bar" ? "horizontal" : to === "column" ? "vertical" : undefined);
                assert.equal(shape.labelAxisTitle, to === "pie" ? undefined : "Period");
                assert.equal(shape.label, "DATE");
                assert.equal(shape.weekStart, "sunday");
                assert.deepEqual(shape.values, [{ id: "ir7", col: "AMOUNT", fn: "sum" }]);
            }
            assert.deepEqual(switchType(after, from), before);
        }
    }
});

test("required roles and validation messages use the edited composable's exact document path", () => {
    const draft = draftFrom("calendar", null, columns);
    assert.equal(ready(draft), false);
    assert.equal(ready({ ...draft, start: "DATE", title: "TITLE" }), true);
    assert.equal(ready(switchType(draft, "line")), false);
    assert.equal(ready({ ...draft, type: "line", label: "DATE" }), true);
    const path = "tables.chart2.composables[3]";
    const errors = { [path + ".values[0].col"]: ["column"], [path + ".values[0]"]: ["metric"],
        [path + ".sort.by"]: ["sort"], "tables.chart.composables[3].label": ["other table"], [path + ".values[1].fn"]: ["other metric"] };
    assert.deepEqual(fieldMessages(errors, path, "col"), ["column", "metric"]);
    assert.deepEqual(fieldMessages(errors, path, "fn"), ["metric"]);
    assert.deepEqual(fieldMessages(errors, path, "sort.by"), ["sort"]);
    assert.deepEqual(fieldMessages(errors, path, "label"), []);
});

test("preview and Apply allocate the same table and replace an edited visualization in place", () => {
    const source = reportState();
    source.tables.chart = { from: "base", composables: [] };
    const id = nextTableId(source, "chart");
    const draft = { ...draftFrom("chart", original, columns), start: "DATE", title: "TITLE" };
    const target = { baseTableId: "base" };
    const preview = structuredClone(source);
    writeView(preview, draft, target, columns);
    assert.equal(preview.activeTable, id);
    assert.equal(source.activeTable, "base");
    writeView(source, draft, target, columns);
    assert.deepEqual(source, preview);
    source.tables[id].composables.push({ kind: "labels", labels: { DATE: "Event date", ir1: "Metric" } });
    writeView(source, switchType(draft, "calendar"), { location: { tableId: id, composableIndex: 0,
        composable: source.tables[id].composables[0] } }, columns);
    assert.equal(source.activeTable, id);
    assert.equal(source.tables[id].composables[0].kind, "calendar");
    assert.deepEqual(source.tables[id].composables[1].labels, { DATE: "Event date" });
});

test("editing the first metric cannot claim an unchanged trailing metric's id or presentation", () => {
    const shape = { ...original, values: [{ id: "ir7", col: "AMOUNT", fn: "sum" }, { id: "ir9", col: "AMOUNT", fn: "avg" }] };
    const doc = reportState({}, shape, { labels: { ir7: "Revenue", ir9: "Average" },
        formats: { ir7: { mask: "000" }, ir9: { mask: "0.00" } } });
    const target = { location: { tableId: "chart", composableIndex: 0, composable: shape } };
    writeView(doc, { ...draftFrom("chart", shape, columns), fn: "avg" }, target, columns);
    const [edited, labels, formats] = doc.tables.chart.composables;
    assert.equal(edited.values[0].fn, "avg");
    assert.ok(!["ir7", "ir9"].includes(edited.values[0].id));
    assert.deepEqual(edited.values[1], shape.values[1]);
    assert.notEqual(edited.values[1], shape.values[1]);
    assert.deepEqual(labels.labels, { ir9: "Average" });
    assert.deepEqual(formats.formats, { ir9: { mask: "0.00" } });
});
