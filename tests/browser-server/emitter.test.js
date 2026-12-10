import assert from "node:assert/strict";
import test from "node:test";
import { createSqliteDb } from "../../src/browser-server/db.js";
import { ExprError, parseExpression } from "../../src/browser-server/expressions/parser.js";
import { emitSqlite } from "../../src/browser-server/expressions/emitter.js";

test("emitter produces parameterized SQL for comparisons and arithmetic", () => {
    const ast = parseExpression("AMOUNT + 5 > 100");
    const { sql, bindings } = emitSqlite(ast);
    assert.equal(sql, `(("AMOUNT" + ?) > ?)`);
    assert.deepEqual(bindings, [5, 100]);
});

test("emitter maps physical column aliases when provided", () => {
    const ast = parseExpression("AMOUNT > 50");
    const { sql, bindings } = emitSqlite(ast, { AMOUNT: "__irc0" });
    assert.equal(sql, `("__irc0" > ?)`);
    assert.deepEqual(bindings, [50]);
});

test("emitter produces SQLite CONTAINS and STARTS_WITH syntax", () => {
    const containsAst = parseExpression("CONTAINS(CUSTOMER, 'Acme')");
    const containsRes = emitSqlite(containsAst);
    assert.equal(containsRes.sql, `(LOWER("CUSTOMER") LIKE ? ESCAPE '\\')`);
    assert.deepEqual(containsRes.bindings, ["%acme%"]);

    const startsWithAst = parseExpression("STARTS_WITH(CUSTOMER, 'Stark')");
    const startsWithRes = emitSqlite(startsWithAst);
    assert.equal(startsWithRes.sql, `(LOWER("CUSTOMER") LIKE ? ESCAPE '\\')`);
    assert.deepEqual(startsWithRes.bindings, ["stark%"]);
});

test("emitter produces SQLite date functions", () => {
    const yearAst = parseExpression("YEAR(ORDER_DATE) = 2025");
    const yearRes = emitSqlite(yearAst);
    assert.equal(yearRes.sql, `(CAST(strftime('%Y', "ORDER_DATE") AS INTEGER) = ?)`);
    assert.deepEqual(yearRes.bindings, [2025]);

    const truncAst = parseExpression("DATE_TRUNC('month', ORDER_DATE)");
    const truncRes = emitSqlite(truncAst);
    assert.equal(truncRes.sql, `strftime('%Y-%m-01', "ORDER_DATE")`);
});

test("DATE_TRUNC computes Monday weeks and calendar quarters across date boundaries", async () => {
    const db = await createSqliteDb();
    try {
        for (const [day, monday, quarter] of [
            ["2023-12-31", "2023-12-25", "2023-10-01"],
            ["2024-01-01", "2024-01-01", "2024-01-01"],
            ["2024-03-31", "2024-03-25", "2024-01-01"],
            ["2024-04-01", "2024-04-01", "2024-04-01"],
        ]) {
            for (const [unit, expected] of [["week", monday], ["quarter", quarter]]) {
                const { sql, bindings } = emitSqlite(parseExpression(`DATE_TRUNC('${unit}', TO_DATE('${day}'))`));
                assert.equal(db.queryScalar(`SELECT ${sql}`, bindings), expected);
            }
        }
        const nested = emitSqlite(parseExpression(
            "DATE_TRUNC('QUARTER', DATE_TRUNC('QUARTER', TO_DATE('2024-09-29')))"));
        assert.deepEqual(nested.bindings, ["2024-09-29"]);
        assert.equal(db.queryScalar(`SELECT ${nested.sql}`, nested.bindings), "2024-07-01");
    } finally {
        db.close();
    }
});

test("DATE_TRUNC rejects unknown units and nonliteral units", () => {
    for (const arg of ["'HOUR'", "ORDER_DATE"]) {
        assert.throws(() => emitSqlite(parseExpression(`DATE_TRUNC(${arg}, ORDER_DATE)`)), {
            name: ExprError.name,
            message: "DATE_TRUNC unit must be the literal 'DAY', 'WEEK', 'MONTH', 'QUARTER', or 'YEAR'",
        });
    }
});

test("emitter produces SQLite IN_LIST syntax", () => {
    const inAst = parseExpression("IN_LIST(STATUS, 'NEW', 'PENDING')");
    const inRes = emitSqlite(inAst);
    assert.equal(inRes.sql, `("STATUS" IN (?, ?))`);
    assert.deepEqual(inRes.bindings, ["NEW", "PENDING"]);
});
