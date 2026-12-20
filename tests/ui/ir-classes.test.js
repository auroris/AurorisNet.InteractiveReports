import assert from "node:assert/strict";
import test from "node:test";
import { columnClasses } from "../../src/client/report/classes.js";

test("column class parsing keeps safe unique tokens and filters reserved state", () => {
    assert.deepEqual(
        columnClasses(["amount-column", "amount-column", "emphasized", "ir-empty", "bad.token"]),
        ["amount-column", "emphasized"]);
    assert.throws(
        () => columnClasses("amount-column ir-row", { strict: true }),
        /invalid or reserved/i);
});

test("class lists stop at twenty tokens, or refuse the twenty-first in strict mode", () => {
    const twentyOne = Array.from({ length: 21 }, (_, index) => `c${index + 1}`);
    assert.deepEqual(columnClasses(twentyOne), twentyOne.slice(0, 20));
    assert.deepEqual(columnClasses(twentyOne.slice(0, 20), { strict: true }), twentyOne.slice(0, 20));
    assert.throws(() => columnClasses(twentyOne, { strict: true }), /at most 20 CSS classes/);
    assert.deepEqual(columnClasses([...twentyOne.slice(0, 20), "c1", "c20"], { strict: true }), twentyOne.slice(0, 20),
        "a repeated class does not count towards the limit");
});

test("class tokens are limited to 64 characters, cannot start with a digit or hyphen, and reserve ir- in any case", () => {
    const longest = "a".repeat(64);
    assert.deepEqual(columnClasses([longest, longest + "a"]), [longest]);
    assert.deepEqual(columnClasses(["_ok", "A-b_2", "1st", "-lead", "IR-row", "Ir-cell", "irregular", "é"]),
        ["_ok", "A-b_2", "irregular"]);
    for (const token of [longest + "a", "1st", "-lead", "IR-row", "bad.token", "a;b"])
        assert.throws(() => columnClasses([token], { strict: true }), new RegExp(`“${token.replace(".", "\\.")}” is invalid or reserved`));
});

test("class input is a whitespace-separated string or an array; anything else selects no class", () => {
    assert.deepEqual(columnClasses("  amount-column \t emphasized\namount-column "), ["amount-column", "emphasized"]);
    assert.deepEqual(columnClasses([" padded ", 5, null, { name: "x" }, "kept"]), ["padded", "kept"]);
    assert.throws(() => columnClasses(["kept", 5], { strict: true }), /“5” is invalid or reserved/);
    for (const value of [undefined, null, 42, { 0: "a" }, ""])
        assert.deepEqual(columnClasses(value, { strict: true }), []);
});
