// Validation of what an embedding page hands the element: links, the control list, the first page size and column
// presentation. A page supplies these as plain values, so the validators are the only thing between a typo or a
// hostile value and the report's markup.

import assert from "node:assert/strict";
import test from "node:test";
import {
    columnPresentation, controlList, linkSettings, pageSize, presentColumn, validateEditProjection,
} from "../../src/client/report/embedding.js";
import { substituteEditUrl } from "../../src/client/report/render/edit-link.js";

test("create links accept relative and http(s) URLs and reject script, data and malformed ones", () => {
    for (const link of [
        { url: "/orders/new" },
        { url: "orders/new?x=1" },
        { url: "https://host.example/new" },
        { url: "HTTP://host.example/new" },
        { url: "//host.example/new" },
        { url: "/new", mode: "navigate", target: "_blank", label: "New order" },
        { url: "/new", label: null },
        { mode: "event" },
        { mode: "event", label: "New order" },
    ]) assert.deepEqual(linkSettings(link), link, JSON.stringify(link));

    for (const [link, message] of [
        [{ url: "javascript:alert(1)" }, /relative or HTTP\(S\)/],
        [{ url: "JaVaScRiPt:alert(1)" }, /relative or HTTP\(S\)/],
        [{ url: "java\tscript:alert(1)" }, /relative or HTTP\(S\)/],
        [{ url: "data:text/html,x" }, /relative or HTTP\(S\)/],
        [{ url: "vbscript:x" }, /relative or HTTP\(S\)/],
        [{ url: "mailto:orders@host.example" }, /relative or HTTP\(S\)/],
        [{ url: " /new" }, /control characters/],
        [{ url: "/new\n" }, /control characters/],
        [{ url: "/new order" }, /control characters/],
        [{ url: "/new\\x" }, /control characters/],
        [{ url: "/new/{ID}" }, /cannot contain column placeholders/],
        [{ url: "/new}" }, /cannot contain column placeholders/],
        [{ url: "/x", mode: "popup" }, /navigate or event/],
        [{ url: 5 }, /Invalid link setting: url/],
        [{ url: "/x", extra: "y" }, /Invalid link setting: extra/],
        [{ urlTemplate: "/x/{ID}" }, /Invalid link setting: urlTemplate/],
        [{ mode: "navigate" }, /navigation URL is required/],
        [{}, /navigation URL is required/],
        [{ url: "   " }, /navigation URL is required/],
        [[], /must be an object/],
        ["/new", /must be an object/],
    ]) assert.throws(() => linkSettings(link), { name: "TypeError", message }, JSON.stringify(link));

    const supplied = { url: "/orders/new" };
    assert.notEqual(linkSettings(supplied), supplied, "the element keeps a copy the page cannot change afterwards");
});

test("edit links need a placeholder and cannot put one where the scheme goes", () => {
    for (const link of [
        { urlTemplate: "/orders/{ID}" },
        { urlTemplate: "{BASE}/edit/{ID}" },
        { urlTemplate: "https://host.example/orders/{ID}?region={REGION}", label: "Open", target: "_self" },
        { urlTemplate: "/orders/{ID}", mode: "event" },
    ]) assert.deepEqual(linkSettings(link, true), link, JSON.stringify(link));

    for (const [link, message] of [
        [{ urlTemplate: "/orders" }, /must contain a column placeholder/],
        [{ urlTemplate: "/orders/{}" }, /must contain a column placeholder/],
        [{ urlTemplate: "javascript:{ID}" }, /relative or HTTP\(S\)/],
        [{ urlTemplate: "{SCHEME}:alert(1)" }, /relative or HTTP\(S\)/],
        [{ urlTemplate: "/orders/{ID} " }, /control characters/],
        [{ url: "/orders/{ID}" }, /Invalid link setting: url/],
        [{ mode: "event" }, /navigation URL is required/],
    ]) assert.throws(() => linkSettings(link, true), { name: "TypeError", message }, JSON.stringify(link));
});

test("an edit-link placeholder may name a column with spaces, and nothing outside a placeholder may hold one", () => {
    for (const link of [
        { urlTemplate: "/customers/{Customer Name}" },
        { urlTemplate: "/customers/{Customer Name}/orders/{ID}?placed={Order Date}" },
        { urlTemplate: "{Base Address}/edit/{ID}" },
    ]) assert.deepEqual(linkSettings(link, true), link, JSON.stringify(link));

    for (const [link, message] of [
        [{ urlTemplate: "/customer list/{Customer Name}" }, /control characters/],
        [{ urlTemplate: "/customers/{Customer Name} " }, /control characters/],
        [{ urlTemplate: " /customers/{Customer Name}" }, /control characters/],
        [{ urlTemplate: "/customers/{Customer Name}?q=a b" }, /control characters/],
        [{ urlTemplate: "/customers/{Customer\tName}" }, /control characters/],
        [{ urlTemplate: "/customers/{Customer\nName}" }, /control characters/],
        [{ urlTemplate: "/customers/{Customer\\Name}" }, /control characters/],
        [{ urlTemplate: "/customers/{ID}/{ }" }, /control characters/],
        [{ urlTemplate: "/customers/{ }" }, /control characters/],
        [{ urlTemplate: "/customers/{Customer Name" }, /control characters/],
        [{ urlTemplate: "{Scheme Name}:alert(1)" }, /relative or HTTP\(S\)/],
    ]) assert.throws(() => linkSettings(link, true), { name: "TypeError", message }, JSON.stringify(link));

    assert.throws(() => linkSettings({ url: "/new/{Customer Name}" }), { name: "TypeError", message: /cannot contain column placeholders/ });

    // The override reaches the row the same way the definition's own link does.
    const schema = { editLink: { urlTemplate: "/orders/{Customer Name}" } };
    const override = linkSettings({ urlTemplate: "/customers/{customer name}/edit" }, true);
    assert.doesNotThrow(() => validateEditProjection({ schema, _editLink: override }));
    assert.equal(substituteEditUrl(override.urlTemplate, { "Customer Name": "Ada & Co" }), "/customers/Ada%20%26%20Co/edit");
});

test("null and undefined pass through so a host can hide a definition's link or restore it", () => {
    for (const edit of [false, true]) {
        assert.equal(linkSettings(null, edit), null);
        assert.equal(linkSettings(undefined, edit), undefined);
    }
});

test("an edit override may only use columns the report's own edit link declares", () => {
    const schema = { editLink: { urlTemplate: "/orders/{ID}/{REGION}" } };
    assert.doesNotThrow(() => validateEditProjection({ schema, _editLink: { urlTemplate: "/edit/{region}/{id}" } }),
        "declared columns match in any case");
    assert.doesNotThrow(() => validateEditProjection({ schema, _editLink: null }));
    assert.doesNotThrow(() => validateEditProjection({ schema, _editLink: undefined }));
    assert.throws(() => validateEditProjection({ schema, _editLink: { urlTemplate: "/edit/{ID}/{SECRET}" } }),
        { name: "TypeError", message: /Edit column 'SECRET' must be declared/ });
    assert.throws(() => validateEditProjection({ schema: {}, _editLink: { urlTemplate: "/edit/{ID}" } }),
        { name: "TypeError", message: /Edit column 'ID' must be declared/ },
        "a report without an edit link projects no hidden columns to build one from");
});

test("column presentation rejects names that differ only by case, unknown settings and wrong types", () => {
    const supplied = { ID: { label: "Identifier", helpText: null, hideLabel: true }, Notes: {} };
    const accepted = columnPresentation(supplied);
    assert.deepEqual(accepted, supplied);
    assert.notEqual(accepted.ID, supplied.ID, "settings are copied");
    assert.equal(columnPresentation(null), null);
    assert.equal(columnPresentation(undefined), null);

    for (const [value, message] of [
        [{ ID: {}, id: {} }, /unique ignoring case/],
        [{ ID: { filterable: true } }, /Unknown column presentation setting: filterable/],
        [{ ID: { label: 5 } }, /Invalid column presentation setting: label/],
        [{ ID: { helpText: true } }, /Invalid column presentation setting: helpText/],
        [{ ID: { hideLabel: "yes" } }, /Invalid column presentation setting: hideLabel/],
        [{ " ": {} }, /requires a name and presentation settings/],
        [{ ID: null }, /requires a name and presentation settings/],
        [{ ID: [] }, /requires a name and presentation settings/],
        [[], /must be an object/],
        ["ID", /must be an object/],
    ]) assert.throws(() => columnPresentation(value), { name: "TypeError", message }, JSON.stringify(value));
});

test("a presented label replaces the column's own and matches its name in any case", () => {
    const column = { name: "ID", label: "ID", type: "number" };
    assert.deepEqual(presentColumn({ _columnPresentation: { id: { label: "Identifier" } } }, column),
        { name: "ID", label: "Identifier", type: "number" });
    assert.equal(presentColumn({ _columnPresentation: { ID: { label: null, helpText: "Key" } } }, column), column,
        "a cleared label leaves the column as it is");
    assert.equal(presentColumn({ _columnPresentation: { OTHER: { label: "Other" } } }, column), column);
    assert.equal(presentColumn({}, column), column);
});

test("the first page size accepts positive safe integers only", () => {
    assert.equal(pageSize("8"), 8);
    assert.equal(pageSize(8), 8);
    assert.equal(pageSize(null), null);
    assert.equal(pageSize(undefined), null);
    for (const value of [0, -1, "08", "8 ", 1.5, "abc", "", true, 2 ** 53, "9007199254740992"])
        assert.throws(() => pageSize(value), { name: "TypeError", message: /positive safe integer/ }, String(value));
});

test("control lists take their canonical spelling, drop repeats and name the unknown control", () => {
    assert.deepEqual(controlList("search  FILTER\tsearch"), ["search", "filter"]);
    assert.deepEqual(controlList(["columnsettings", " Download ", "CONTROLBREAK"]), ["columnSettings", "download", "controlBreak"]);
    assert.deepEqual(controlList("search -HELP -columnsettings"), ["search", "-help", "-columnSettings"]);
    assert.throws(() => controlList("-"), /Unknown report control/);
    assert.throws(() => controlList("--help"), /Unknown report control/);
    assert.deepEqual(controlList(""), [], "an empty list switches every control off");
    assert.deepEqual(controlList([]), []);
    assert.equal(controlList(null), null, "null follows the server's suggestions again");
    assert.equal(controlList(undefined), null);
    assert.throws(() => controlList("search export"), { name: "TypeError", message: "Unknown report control: export" });
    assert.throws(() => controlList([5]), { name: "TypeError", message: "Unknown report control: 5" });
    assert.throws(() => controlList(5), { name: "TypeError", message: /list of control names or null/ });
    assert.throws(() => controlList({ search: true }), { name: "TypeError", message: /list of control names or null/ });
});
