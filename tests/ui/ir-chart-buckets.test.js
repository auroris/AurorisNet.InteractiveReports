import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fillBuckets, formatBucketLabel } from "../../src/client/report/render/chart-buckets.js";

test("each bucket has an English and French Canadian label for its returned civil date", () => {
    const units = ["day", "week", "month", "quarter", "year"];
    const date = "2026-03-02T00:00:00+14:00";
    assert.deepEqual(units.map(unit => formatBucketLabel(unit, date, "en")),
        ["2 Mar 2026", "Week of 2 Mar 2026", "Mar 2026", "Q1 2026", "2026"]);
    assert.deepEqual(units.map(unit => formatBucketLabel(unit, date, "fr-CA")),
        ["2 mars 2026", "Semaine du 2 mars 2026", "mars 2026", "T1 2026", "2026"]);
    assert.equal(formatBucketLabel("quarter", "2026-12-01", "en"), "Q4 2026");
});

const points = dates => dates.map((label, i) => ({ label, value: String(i + 1) }));

test("gap filling crosses year, quarter, month, week and leap-day boundaries in either direction", () => {
    for (const [unit, weekStart, sequence] of [
        ["year", null, ["2024-01-01", "2025-01-01", "2026-01-01"]],
        ["quarter", null, ["2025-10-01", "2026-01-01", "2026-04-01"]],
        ["month", null, ["2025-12-01", "2026-01-01", "2026-02-01"]],
        ["week", "sunday", ["2025-12-28", "2026-01-04", "2026-01-11"]],
        ["week", "monday", ["2025-12-29", "2026-01-05", "2026-01-12"]],
        ["day", null, ["2024-02-28", "2024-02-29", "2024-03-01"]],
        ["day", null, ["0099-12-31", "0100-01-01", "0100-01-02"]],
    ]) {
        for (const dates of [sequence, sequence.toReversed()]) {
            const input = points([dates[0], dates[2]]);
            const actual = fillBuckets(input, unit, weekStart, "sum", 3);
            assert.deepEqual(actual, { points: [input[0], { label: dates[1], value: 0 }, input[1]], reason: null });
        }
    }
});

test("zero and null gaps retain the original blank, duplicate and exact points", () => {
    const input = points([null, "2026-01-01", "2026-01-01", "2026-01-03"]).map(Object.freeze);
    Object.freeze(input);
    for (const fn of ["count", "CountDistinct", "count_distinct", "sum", "avg", "median", "min", "max", undefined]) {
        const value = ["count", "CountDistinct", "count_distinct", "sum"].includes(fn) ? 0 : null;
        assert.deepEqual(fillBuckets(input, "day", null, fn, 5).points,
            [input[0], input[1], input[2], { label: "2026-01-02", value }, input[3]]);
    }
    const capped = fillBuckets(input, "day", null, "count", 4);
    assert.equal(capped.points, input);
    assert.equal(capped.reason, "limit");
});

test("value order and over-limit spans return all original points without partial fills", () => {
    const input = points(["0001-01-01", "9999-12-31"]);
    for (const [sort, reason] of [["value", "sort"], ["label", "limit"]]) {
        const result = fillBuckets(input, "day", null, "sum", 1000, sort);
        assert.equal(result.points, input);
        assert.equal(result.reason, reason);
    }
});

test("civil-day filling crosses Santiago's midnight daylight-saving change", () => {
    const source = new URL("../../src/client/report/render/chart-buckets.js", import.meta.url);
    const result = execFileSync(process.execPath, ["--input-type=module", "-e", `
        import { fillBuckets, formatBucketLabel } from ${JSON.stringify(source.href)};
        const input = [{ label: "2025-09-06", value: 1 }, { label: "2025-09-08", value: 2 }];
        console.log(JSON.stringify({
            localMidnightHour: new Date(2025, 8, 7, 0).getHours(),
            offsetChange: new Date(2025, 8, 6, 12).getTimezoneOffset() - new Date(2025, 8, 8, 12).getTimezoneOffset(),
            labels: fillBuckets(input, "day", null, "sum", 3).points.map(p => formatBucketLabel("day", p.label, "en")),
        }));
    `], { env: { ...process.env, TZ: "America/Santiago" }, encoding: "utf8" });
    assert.deepEqual(JSON.parse(result), {
        localMidnightHour: 1, offsetChange: 60, labels: ["6 Sept 2025", "7 Sept 2025", "8 Sept 2025"],
    });
});
