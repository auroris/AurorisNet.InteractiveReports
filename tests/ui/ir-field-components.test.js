import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { createRef, h } from "preact";
import { translate } from "../../src/client/core/localization.js";
import { mount } from "../../src/client/core/preact-mount.js";
import { AggregateRows, ColorPick, ColumnSelect, DirectionSelect, ExpressionEditor,
    Field, FieldGroup, FunctionSelect, NullsSelect, RowList } from "../../src/client/report/components/fields.js";

const window = new Window();
Object.assign(globalThis, { window, document: window.document, ShadowRoot: window.ShadowRoot });

const columns = [
    { name: "QTY", label: "Quantity", type: "number", computed: true },
    { name: "GROUP NAME", label: "Group", type: "text" },
    { name: "WHEN", label: "When", type: "date" },
];

function fixture(t) {
    const host = document.createElement("div");
    const root = host.attachShadow({ mode: "open" });
    const slot = document.createElement("div");
    root.append(slot);
    document.body.append(host);
    const w = { t: (key, params) => translate("en", key, params), showError: assert.fail,
        schema: { columns, capabilities: { aggregateFunctions: { number: ["sum", "count"], text: ["count"], date: [] },
            expressionFunctions: ["ROUND", "UPPER"] } } };
    let unmount;
    t.after(() => { unmount?.(); host.remove(); });
    return { w, root, slot, render: vnode => { unmount = mount(w, slot, vnode); } };
}

function change(select, value) {
    select.value = value;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
}

test("native groups, column, direction and null selects retain labels, choices and selected values", t => {
    const { w, slot, render } = fixture(t);
    const edits = [];
    render(h(FieldGroup, { label: "Sort" },
        h(Field, { row: true, label: "Column" }, h(ColumnSelect, { columns, value: "QTY", required: true,
            placeholder: "Choose a column", "aria-label": "Column", onChange: v => edits.push(v) })),
        h(DirectionSelect, { w, value: "desc", onChange: v => edits.push(v) }),
        h(NullsSelect, { w, value: "last", onChange: v => edits.push(v) })));
    assert.equal(slot.querySelector("fieldset legend").textContent, "Sort");
    const [col, direction, nulls] = slot.querySelectorAll("select");
    assert.deepEqual([...slot.querySelectorAll("label > span")].map(el => el.textContent), ["Column", "Direction", "Null Sorting"]);
    assert.equal(col.required, true);
    assert.equal(col.getAttribute("aria-label"), "Column");
    assert.equal(col.value, "QTY");
    assert.equal(direction.value, "desc");
    assert.equal(nulls.value, "last");
    assert.deepEqual([...nulls.options].map(o => o.value), ["", "first", "last"]);
    change(col, "GROUP NAME");
    change(direction, "asc");
    change(nulls, "");
    assert.deepEqual(edits, ["GROUP NAME", "asc", ""]);
    render(h(ColumnSelect, { columns, onChange: v => edits.push(v) }));
    assert.equal(slot.querySelector("select").value, "QTY");
    assert.equal(slot.querySelectorAll("option").length, columns.length);
});

test("a disabled color retains its last native selection and accepts staged column values", t => {
    const { w, slot, render } = fixture(t);
    let color;
    const show = value => render(h(ColorPick, {
        w, value, label: "Text", fallback: "#aabbcc", onChange: next => { color = next; show(next); },
    }));
    show(null);
    const [enabled, input] = slot.querySelectorAll("input");
    assert.equal(enabled.type, "checkbox");
    assert.equal(enabled.checked, false);
    assert.equal(input.getAttribute("aria-label"), w.t("columns.colorAria", { label: "Text" }));
    assert.equal(input.value, "#aabbcc");
    enabled.click();
    assert.equal(color, "#aabbcc");
    input.value = "#112233";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(color, "#112233");
    enabled.click();
    assert.equal(color, null);
    assert.equal(input.value, "#112233");
    input.value = "#335577";
    input.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(color, null);
    enabled.click();
    assert.equal(color, "#335577");
    show("#112200");
    assert.equal(input.value, "#112200");
    show(null);
    assert.equal(enabled.checked, false);
    assert.equal(input.value, "#112200");
});

test("row lists start empty with a blank control, cap added rows, retain focus and omit unfinished rows", async t => {
    const { w, root, slot, render } = fixture(t);
    let values;
    render(h(RowList, { w, initial: [], max: 2, addLabel: "Term", onChange: next => { values = next; },
        readRow: item => item?.trim() || null, renderRow: (item, update) =>
            h("input", { value: item ?? "", onInput: event => update(event.currentTarget.value) }) }));
    const add = slot.querySelector(".ir-add-row");
    assert.equal(add.textContent, "+ Term");
    assert.equal(add.type, "button");
    assert.equal(slot.querySelectorAll("input").length, 1);
    assert.deepEqual(values, []);
    add.click();
    add.click();
    await Promise.resolve();
    assert.equal(slot.querySelectorAll("input").length, 2);
    const last = slot.querySelectorAll("input")[1];
    last.focus();
    last.value = "  Second  ";
    last.dispatchEvent(new window.Event("input", { bubbles: true }));
    await Promise.resolve();
    assert.deepEqual(values, ["Second"]);
    const remove = slot.querySelector('[aria-label="Remove row"]');
    remove.click();
    await Promise.resolve();
    assert.equal(slot.querySelector("input"), last);
    assert.equal(root.activeElement, last);
    slot.querySelector('[aria-label="Remove row"]').click();
    await Promise.resolve();
    assert.deepEqual(values, []);
    assert.equal(slot.querySelectorAll("input").length, 0);
    add.click();
    await Promise.resolve();
    assert.equal(slot.querySelector("input").value, "");
});

test("row lists preserve every initial row and allow additions with an unlimited cap", async t => {
    const { w, slot, render } = fixture(t);
    for (const max of [0, null]) {
        let values;
        render(h(RowList, { key: String(max), w, initial: ["first", "second"], max,
            renderRow: item => h("input", { value: item ?? "" }), onChange: next => { values = next; } }));
        assert.deepEqual(values, ["first", "second"]);
        slot.querySelector(".ir-add-row").click();
        await Promise.resolve();
        assert.equal(slot.querySelectorAll("input").length, 3);
    }
});

test("function select preserves eligible choices and falls back on terminal column type changes", t => {
    const { w, slot, render } = fixture(t);
    const values = [];
    const show = (col, value, columns) => render(h(FunctionSelect, { w, col, columns, value, onChange: v => values.push(v) }));
    show("QTY", "count");
    const fn = slot.querySelector("select");
    assert.equal(fn.value, "count");
    assert.deepEqual([...fn.options].map(o => o.value), ["sum", "count"]);
    assert.equal(fn.options[0].text, w.t("aggregate.sum"));
    change(fn, "sum");
    show("group name", "sum", columns);
    assert.equal(fn.value, "count");
    show("QTY", "count", columns);
    assert.equal(fn.value, "count");
    assert.deepEqual(values, ["sum", "count"]);
    show("", "count");
    assert.equal(fn.options.length, 0);
    assert.equal(values.at(-1), "");
});

test("aggregate rows emit eligible function and column pairs in order and omit unsupported pairs", async t => {
    const { w, slot, render } = fixture(t);
    let values;
    render(h(AggregateRows, { w, initial: [{ col: "QTY", fn: "sum" }], onChange: next => { values = next; } }));
    assert.deepEqual(values, [{ col: "QTY", fn: "sum" }]);
    const [fn, col] = slot.querySelectorAll("select");
    assert.equal(col.options[1].text, "ƒ Quantity");
    assert.equal(fn.value, "sum");
    change(col, "GROUP NAME");
    await Promise.resolve();
    assert.equal(fn.value, "count");
    assert.deepEqual(values, [{ col: "GROUP NAME", fn: "count" }]);
    change(col, "WHEN");
    await Promise.resolve();
    assert.equal(fn.options.length, 0);
    assert.equal(col.value, "WHEN");
    assert.deepEqual(values, []);
    change(col, "QTY");
    await Promise.resolve();
    slot.querySelector(".ir-add-row").click();
    await Promise.resolve();
    const [, secondColumn] = slot.querySelectorAll(".ir-dlgrow")[1].querySelectorAll("select");
    change(secondColumn, "GROUP NAME");
    await Promise.resolve();
    assert.deepEqual(values, [{ col: "QTY", fn: "sum" }, { col: "GROUP NAME", fn: "count" }]);
    slot.querySelector('[aria-label="Remove row"]').click();
    await Promise.resolve();
    assert.deepEqual(values, [{ col: "GROUP NAME", fn: "count" }]);
});

test("aggregate rows omit stale columns until the reader selects an available option", async t => {
    const { w, slot, render } = fixture(t);
    w.schema.capabilities.aggregateFunctions.other = ["count"];
    let values;
    const initial = ["GONE", "qty", "QTY"].map(col => ({ col, fn: "count" }));
    render(h(AggregateRows, { w, initial, onChange: next => { values = next; } }));
    assert.deepEqual(values, [{ col: "QTY", fn: "count" }]);
    const [first, second] = slot.querySelectorAll(".ir-dlgrow");
    for (const row of [first, second]) {
        const [fn, col] = row.querySelectorAll("select");
        assert.equal(fn.options.length, 0);
        assert.equal(col.value, "");
    }
    change(first.querySelectorAll("select")[1], "GROUP NAME");
    await Promise.resolve();
    assert.deepEqual(values, [{ col: "GROUP NAME", fn: "count" }, { col: "QTY", fn: "count" }]);
});

test("expressions preserve selections, keyboard activation, required messages and value-picker focus", t => {
    const { w, root, slot, render } = fixture(t);
    const editorRef = createRef();
    let value = "  old + 2 ";
    let result = "value";
    const show = () => render(h(ExpressionEditor, { w, result, value, editorRef, placeholder: "Expression",
        onChange: next => { value = next; show(); } }));
    show();
    const area = slot.querySelector("textarea");
    const button = label => [...slot.querySelectorAll("button")].find(b => b.textContent === label);
    assert.equal(editorRef.current.read(), "old + 2");
    assert.equal(area.required, true);
    assert.equal(Number(area.rows), 3);
    assert.ok(button("CASE WHEN … END"));
    area.setSelectionRange(2, 5);
    const groupToken = button("Group");
    groupToken.focus();
    // Native keyboard button activation produces a click with a zero click count.
    groupToken.dispatchEvent(new window.MouseEvent("click", { bubbles: true, detail: 0 }));
    assert.equal(value, "  `GROUP NAME` + 2 ");
    assert.equal(root.activeElement, area);
    assert.equal(area.selectionEnd, area.selectionStart);
    editorRef.current.set(" A ");
    assert.equal(value, " A ");
    assert.equal(area.selectionStart, value.length);
    assert.equal(editorRef.current.read(), "A");
    editorRef.current.set("");
    button("When").click();
    button("≤").click();
    button("ROUND").click();
    assert.equal(value, "`WHEN` <= ROUND(");
    result = "predicate";
    show();
    assert.equal(Number(area.rows), 4);
    assert.equal(button("CASE WHEN … END"), undefined);
    area.value = "  ";
    area.dispatchEvent(new window.Event("input", { bubbles: true }));
    assert.equal(value, "  ");
    assert.throws(() => editorRef.current.read(), { message: w.t("expression.enterCondition") });
    result = "value";
    show();
    assert.throws(() => editorRef.current.read(), { message: w.t("expression.enterExpression") });
});
