import assert from "node:assert/strict";
import test from "node:test";
import { addDays, civil, eventDates, firstWeekday, hourLayout, localDay, monthLanes, movePeriod,
    visibleRange, weekOf, weeksOf, weekSegments } from "../../src/client/report/calendar/layout.js";

test("civil arithmetic handles leap centuries, month clamps, and local clock changes", () => {
    assert.equal(civil(7, 2, 9), "0007-02-09");
    assert.equal(localDay(new Date(2026, 0, 4, 23)), "2026-01-04");
    assert.equal(addDays("2000-03-01", -1), "2000-02-29");
    assert.equal(addDays("1900-02-28", 1), "1900-03-01");
    assert.equal(movePeriod("2024-03-31", "month", -1), "2024-02-29");
    assert.equal(movePeriod("2026-12-31", "list", 1), "2027-01-31");
    assert.equal(movePeriod("2026-03-04", "week", 1), "2026-03-11");
    assert.deepEqual(visibleRange("list", "2026-03-29", 0), { from: "2026-03-01", to: "2026-04-01" });
    assert.deepEqual(visibleRange("week", "2026-03-29", 1), { from: "2026-03-23", to: "2026-03-30" });
});

test("the month grid covers each possible first weekday with either week start", () => {
    const months = ["2026-02-01", "2026-06-01", "2026-09-01", "2026-04-01", "2026-01-01", "2026-05-01", "2026-08-01"];
    for (const first of [0, 1]) for (const [weekday, date] of months.entries()) {
        const start = addDays(date, -((weekday + 7 - first) % 7));
        assert.equal(weekOf(date, first), start);
        const range = visibleRange("month", date, first), weeks = weeksOf(range);
        assert.equal(weeks[0][0], start);
        assert.ok(weeks.every(w => w.length === 7));
        assert.equal(addDays(weeks.at(-1)[6], 1), range.to);
        assert.ok(range.to >= movePeriod(date, "month", 1));
        assert.ok(range.to < addDays(movePeriod(date, "month", 1), 7));
    }
});

test("week start respects the setting, locale week data and every regional fallback", () => {
    assert.equal(firstWeekday("monday", "en-US"), 1);
    assert.equal(firstWeekday("sunday", "fr-FR"), 0);
    assert.equal(firstWeekday(null, "fr-FR"), 1);
    const prototype = Intl.Locale.prototype;
    const descriptors = ["weekInfo", "getWeekInfo"].map(key => [key, Object.getOwnPropertyDescriptor(prototype, key)]);
    try {
        for (const [key] of descriptors) delete prototype[key];
        for (const region of "US CA MX BR JP KR TW HK PH IL SA IN ZA".split(" "))
            assert.equal(firstWeekday(null, "en-" + region), 0, region);
        assert.equal(firstWeekday(null, "en-GB"), 1);
    } finally {
        for (const [key, desc] of descriptors) if (desc) Object.defineProperty(prototype, key, desc);
    }
});

test("events clip to week and month edges, and an early end produces a single day", () => {
    const entry = eventDates("2026-01-30T23:15:00-07:00", "2026-02-02");
    const weeks = weeksOf({ from: "2026-01-25", to: "2026-02-08" });
    assert.deepEqual(weeks.map(w => weekSegments([entry], w).map(s => [s.from, s.to])), [
        [["2026-01-30", "2026-01-31"]], [["2026-02-01", "2026-02-02"]],
    ]);
    const early = eventDates("2026-02-02", "2026-01-25");
    assert.equal(early.end, early.start);
    assert.equal(early.timed, false);
    assert.equal(eventDates(null, null), null);
});

test("timed groups split width only while they overlap and reuse freed columns", () => {
    const times = [[8, 10], [9, 11], [10, 12], [12, 12]];
    const result = hourLayout(times.map(([a, b]) => ({ time: a * 60, until: b * 60 })));
    assert.deepEqual(result.map(p => [p.column, p.columns, p.until]), [
        [0, 2, 600], [1, 2, 660], [0, 2, 720], [0, 1, 750],
    ]);
});

test("month bars start at their first visible day and retain the same lane across that run", () => {
    const week = weeksOf({ from: "2026-02-01", to: "2026-02-08" })[0];
    const entries = [0, 1, 2, 3].map(id => ({ id, start: week[0], end: week[0] }));
    entries[0].end = week[1];
    entries[3].end = week[3];
    const days = monthLanes(weekSegments(entries, week), week);
    assert.deepEqual(days[0].overflow, [entries[3]]);
    assert.equal(days[0].lanes[0].span, 2);
    assert.equal(days[1].lanes[0].first, days[0].lanes[0]);
    const bar = days[1].lanes[1];
    assert.equal(bar.entry, entries[3]);
    assert.equal(bar.span, 3);
    assert.equal(days[3].lanes[1].first, bar);
});
