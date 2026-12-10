import { parseDateText } from "../render/format.js";

/** Formats a civil date for the report protocol. */
export function civil(year, month, day) {
    return [String(year).padStart(4, "0"), String(month).padStart(2, "0"), String(day).padStart(2, "0")].join("-");
}

/** Reads the browser's local calendar date without converting it to UTC. */
export function localDay(now) {
    return civil(now.getFullYear(), now.getMonth() + 1, now.getDate());
}

/** Gregorian month length, including century leap-year rules. */
function monthLength(year, month) {
    if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
    return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** Advances a civil day without crossing a daylight-saving boundary in clock time. */
export function addDays(date, delta) {
    let [year, month, day] = date.split("-").map(Number);
    day += delta;
    while (day < 1) {
        if (--month === 0) { year--; month = 12; }
        day += monthLength(year, month);
    }
    while (day > monthLength(year, month)) {
        day -= monthLength(year, month);
        if (++month === 13) { year++; month = 1; }
    }
    return civil(year, month, day);
}

/** Moves a week or a calendar month, clamping the day number to the destination month. */
export function movePeriod(date, layout, step, focused = date) {
    if (layout === "week") return addDays(focused, 7 * step);
    const [year, month] = date.split("-").map(Number);
    const day = Number(focused.slice(-2));
    const index = year * 12 + month - 1 + step;
    const y = Math.floor(index / 12), m = index % 12 + 1;
    return civil(y, m, Math.min(day, monthLength(y, m)));
}

/** Sunday is zero. Explicit report settings take precedence over the host locale. */
export function firstWeekday(setting, locale) {
    if (setting) return setting === "monday" ? 1 : 0;
    let language;
    try { language = new Intl.Locale(locale); } catch { language = new Intl.Locale("en"); }
    const info = language.getWeekInfo?.() ?? language.weekInfo;
    if (info) return info.firstDay % 7;
    return ["US", "CA", "MX", "BR", "JP", "KR", "TW", "HK", "PH", "IL", "SA", "IN", "ZA"]
        .includes(language.maximize().region) ? 0 : 1;
}

/** Returns the beginning of the week containing a civil date. */
export function weekOf(date, first) {
    let [year, month, day] = date.split("-").map(Number);
    if (month < 3) year--;
    const weekday = (year + Math.floor(year / 4) - Math.floor(year / 100) + Math.floor(year / 400)
        + [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4][month - 1] + day) % 7;
    return addDays(date, -((weekday - first + 7) % 7));
}

/** Month fills complete weeks; list covers the month itself. The upper bound is exclusive. */
export function visibleRange(layout, anchor, first) {
    if (layout === "week") {
        const from = weekOf(anchor, first);
        return { from, to: addDays(from, 7) };
    }
    const start = anchor.slice(0, 8) + "01", next = movePeriod(start, "month", 1);
    return layout === "list" ? { from: start, to: next }
        : { from: weekOf(start, first), to: addDays(weekOf(addDays(next, -1), first), 7) };
}

/** Enumerates complete or partial weeks within the visible interval. */
export function weeksOf({ from, to }) {
    const weeks = [];
    for (let day = from; day < to;) {
        const week = [];
        while (day < to && week.length < 7) {
            week.push(day);
            day = addDays(day, 1);
        }
        weeks.push(week);
    }
    return weeks;
}

/** Reads an event's civil dates and local times from the server's displayed date text. */
export function eventDates(startValue, endValue) {
    const start = parseDateText(startValue);
    if (!start) return null;
    const end = parseDateText(endValue);
    const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
    const until = end && end.text + end.timeSeconds >= start.text + start.timeSeconds ? end : start;
    const time = minutes(start.time);
    return {
        start: start.text, end: until.text, startTime: start.time, time, until: minutes(until.time),
        timed: start.text === until.text && (time !== 0 || minutes(until.time) !== 0
            || start.timeSeconds !== "00:00:00" || until.timeSeconds !== "00:00:00"),
    };
}

/** Clips entries to a single visible week. */
export function weekSegments(entries, week) {
    return entries.filter(e => e.start <= week.at(-1) && e.end >= week[0]).map(entry => ({
        entry,
        from: entry.start < week[0] ? week[0] : entry.start,
        to: entry.end > week.at(-1) ? week.at(-1) : entry.end,
    }));
}

/** Keeps a multi-day bar in the same visible lane until the week ends or the entry is hidden. */
export function monthLanes(segments, week) {
    let previous = [];
    return week.map(day => {
        const active = segments.filter(s => s.from <= day && s.to >= day).map(s => s.entry);
        const visible = active.slice(0, 3);
        const lanes = [null, null, null];
        for (const [lane, prior] of previous.entries()) {
            if (prior && visible.includes(prior.entry)) {
                const first = prior.first ?? prior;
                first.span++;
                lanes[lane] = { entry: prior.entry, first };
            }
        }
        for (const entry of visible) {
            if (!lanes.some(cell => cell?.entry === entry)) lanes[lanes.indexOf(null)] = { entry, span: 1 };
        }
        previous = lanes;
        return { lanes, overflow: active.slice(3) };
    });
}

/** Allocates columns within each overlapping timed group, preserving the event's start time. */
export function hourLayout(entries) {
    const positions = [];
    let group = [], ends = [];
    for (const entry of [...entries].sort((a, b) => a.time - b.time || b.until - a.until)) {
        if (ends.every(end => end <= entry.time)) {
            group.forEach(item => { item.columns = ends.length; });
            group = []; ends = [];
        }
        let column = ends.findIndex(end => end <= entry.time);
        if (column < 0) column = ends.length;
        // A point event occupies one half-hour slot when its end time is unknown.
        const until = Math.min(1440, entry.until > entry.time ? entry.until : entry.time + 30);
        ends[column] = until;
        const item = { entry, column, until };
        group.push(item);
        positions.push(item);
    }
    group.forEach(item => { item.columns = ends.length; });
    return positions;
}
