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
    for (const from of ["bar", "column", "line", "area", "pie", "donut", "calendar"]) {
        for (const to of ["bar", "column", "line", "area", "pie", "donut", "calendar"]) {
            const before = switchType(draft, from);
            const after = switchType(before, to);
            const shape = shapeFrom(doc, after, original, columns);
            if (to === "calendar") assert.deepEqual(shape, { kind: "calendar", start: "DATE", title: "TITLE", layout: "month", weekStart: "sunday" });
            else {
                assert.equal(shape.type, to === "column" ? "bar" : to === "donut" ? "pie" : to);
                assert.equal(shape.orientation, to === "bar" ? "horizontal" : to === "column" ? "vertical" : undefined);
                assert.equal(shape.labelAxisTitle, ["pie", "donut"].includes(to) ? undefined : "Period");
                assert.equal(shape.hole, to === "donut" ? true : undefined);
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
    assert.deepEqual(fieldMessages(errors, path, "values[0].col"), ["column", "metric"]);
    assert.deepEqual(fieldMessages(errors, path, "values[0].fn"), ["metric"]);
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

test("converting a customized chart to a calendar keeps supported owner settings and the correct field location", () => {
    const doc = reportState({}, original);
    const nodes = doc.tables.chart.composables;
    nodes.unshift({ kind: "select", columns: ["DATE", "ir7"] }, { kind: "sort", sorts: [{ col: "DATE" }] },
        { kind: "labels", labels: { DATE: "Starts", ir7: "Revenue" } });
    nodes.push({ kind: "break", breaks: ["DATE"] }, { kind: "aggregate", aggregates: [{ col: "ir7", fn: "sum" }] },
        { kind: "highlight", highlights: [] }, { kind: "formats", formats: { DATE: { mask: "YYYY" } } },
        { kind: "filter", filters: [{ expr: "DATE IS NOT NULL" }] });
    doc.tables.base.composables.push({ kind: "sort", sorts: [{ col: "TITLE", dir: "asc" }] });
    const draft = { ...draftFrom("chart", original, columns), type: "calendar", start: "DATE", title: "TITLE" };
    const location = writeView(doc, draft, { location: { tableId: "chart", composableIndex: 3, composable: original } }, columns);
    assert.deepEqual(doc.tables.chart.composables.map(node => node.kind), ["labels", "calendar", "formats", "filter"]);
    assert.deepEqual(doc.tables.chart.composables[0].labels, { DATE: "Starts" });
    assert.equal(location.composableIndex, 1);
    assert.deepEqual(doc.tables.base.composables.at(-1).sorts, [{ col: "TITLE", dir: "asc" }]);
});

test("converting a calendar to a chart removes rules that refer to fields the chart no longer exports", () => {
    const calendar = { kind: "calendar", start: "DATE", title: "TITLE" };
    const doc = reportState({}, calendar, { filters: [{ expr: "AMOUNT > 0" }, { expr: "TITLE IS NOT NULL" }],
        computed: [{ id: "ir6", expr: "AMOUNT * 2" }] });
    const table = doc.tables.calendar;
    doc.tables.child = { from: "calendar", composables: [{ kind: "labels", labels: { TITLE: "Category", ir6: "Double" } }] };
    const draft = { ...draftFrom("calendar", calendar, columns), type: "line", label: "TITLE" };
    writeView(doc, draft, { location: { tableId: "calendar", composableIndex: 0, composable: calendar } }, columns);
    assert.deepEqual(table.composables.find(node => node.kind === "filter").filters, [{ expr: "TITLE IS NOT NULL" }]);
    assert.deepEqual(table.composables.find(node => node.kind === "compute").computed, []);
    assert.deepEqual(doc.tables.child.composables[0].labels, { TITLE: "Category" });
});

test("editing the first metric cannot claim an unchanged trailing metric's id or presentation", () => {
    const shape = { ...original, values: [{ id: "ir7", col: "AMOUNT", fn: "sum" }, { id: "ir9", col: "AMOUNT", fn: "avg" }] };
    const doc = reportState({}, shape, { labels: { ir7: "Revenue", ir9: "Average" },
        formats: { ir7: { mask: "000" }, ir9: { mask: "0.00" } } });
    const target = { location: { tableId: "chart", composableIndex: 0, composable: shape } };
    const draft = draftFrom("chart", shape, columns);
    draft.values[0].fn = "avg";
    writeView(doc, draft, target, columns);
    const [edited, labels, formats] = doc.tables.chart.composables;
    assert.equal(edited.values[0].fn, "avg");
    assert.ok(!["ir7", "ir9"].includes(edited.values[0].id));
    assert.deepEqual(edited.values[1], shape.values[1]);
    assert.notEqual(edited.values[1], shape.values[1]);
    assert.deepEqual(labels.labels, { ir9: "Average" });
    assert.deepEqual(formats.formats, { ir9: { mask: "0.00" } });
});

test("adding a metric preserves the first id and presentation; removing an earlier duplicate preserves the survivor", () => {
    const doc = reportState({}, original, { labels: { ir7: "Revenue" }, formats: { ir7: { mask: "$0.00" } },
        sorts: [{ col: "ir7", dir: "desc" }] });
    const write = draft => writeView(doc, draft, { location: { tableId: "chart", composableIndex: 0,
        composable: doc.tables.chart.composables[0] } }, columns);
    const nodes = doc.tables.chart.composables;
    const draft = draftFrom("chart", original, columns);
    draft.values.push({ col: "AMOUNT", fn: "sum" });
    write(draft);
    const [first, second] = nodes[0].values;
    assert.equal(first.id, "ir7");
    assert.notEqual(second.id, first.id);
    assert.equal(nodes.find(n => n.kind === "labels").labels.ir7, "Revenue");
    assert.equal(nodes.find(n => n.kind === "formats").formats.ir7.mask, "$0.00");
    assert.equal(nodes.find(n => n.kind === "sort").sorts[0].col, "ir7");
    nodes.find(n => n.kind === "labels").labels[second.id] = "Other revenue";
    const edit = draftFrom("chart", nodes[0], columns);
    edit.values.shift();
    write(edit);
    assert.deepEqual(nodes[0].values, [second]);
    assert.deepEqual(nodes.find(n => n.kind === "labels").labels, { [second.id]: "Other revenue" });
});

test("chart drafts keep hidden series, stacking, metrics and sorting and serialize only compatible fields", () => {
    const doc = reportState({}, original);
    const draft = { ...draftFrom("chart", original, columns), series: "TITLE", stack: "stacked", sortBy: "value" };
    draft.values[0].fn = "";
    const build = type => shapeFrom(doc, switchType(draft, type), original, columns);
    assert.equal(build("area").stack, "stacked");
    assert.equal(build("line").stack, undefined);
    assert.equal(build("line").series, "TITLE");
    assert.equal(build("line").values[0].fn, "count");
    assert.equal(build("line").sort.by, "label");
    assert.equal(build("donut").series, undefined);
    assert.equal(build("donut").sort.by, "value");
    assert.equal(build("donut").values[0].fn, undefined);
    assert.equal(build("donut").hole, true);
    assert.equal(draftFrom("chart", build("donut"), columns).type, "donut");
    draft.series = "";
    draft.values.push({ col: "AMOUNT", fn: "avg" });
    assert.equal(build("pie").values.length, 1);
    assert.equal(build("area").values.length, 2);
    const path = "tables.chart.composables[0]";
    const errors = { [path + ".values[1].fn"]: ["second function"], [path + ".values[1]"]: ["second metric"] };
    assert.deepEqual(fieldMessages(errors, path, "values[1].fn"), ["second function", "second metric"]);
    assert.deepEqual(fieldMessages(errors, path, "values[0].fn"), []);
});
