import { translate } from "../../core/localization.js";
import { addDays, movePeriod, weekOf } from "../calendar/layout.js";

const formatters = new Map();

/** Formats a bucket's civil first day without converting it to the host time zone. */
export function formatBucketLabel(unit, dateText, locale) {
    const date = new Date(dateText.slice(0, 10) + "T00:00:00Z");
    const fields = unit === "week" ? "day" : unit === "quarter" ? "year" : unit;
    const key = locale + "/" + fields;
    if (!formatters.has(key)) {
        const options = { timeZone: "UTC", year: "numeric" };
        if (fields !== "year") options.month = "short";
        if (fields === "day") options.day = "numeric";
        formatters.set(key, new Intl.DateTimeFormat(locale === "en" ? "en-GB" : locale, options));
    }
    const label = formatters.get(key).format(date);
    if (unit === "week") return translate(locale, "chart.weekOf", { date: label });
    if (unit === "quarter")
        return translate(locale, "chart.quarterLabel", { quarter: Math.floor(date.getUTCMonth() / 3) + 1, year: label });
    return label;
}

/** Advances one whole bucket on the Gregorian calendar in either display direction. */
function adjacent(date, unit, weekStart, direction) {
    if (unit === "day") return addDays(date, direction);
    if (unit === "week") return addDays(weekOf(date, weekStart === "sunday" ? 0 : 1), direction * 7);
    const months = unit === "year" ? 12 : unit === "quarter" ? 3 : 1;
    return movePeriod(date, "month", direction * months);
}

/** Empty buckets contain zero for additive metrics and a gap for other aggregates. */
export const emptyBucketValue = fn => ["count", "countdistinct", "count_distinct", "sum"].includes(fn?.toLowerCase()) ? 0 : null;

/**
 * Inserts missing civil buckets between returned label/value pairs, retaining blank and duplicate
 * labels. An explicit non-label sort or an over-limit sequence keeps the original points intact.
 */
export function fillBuckets(points, unit, weekStart, fn, maxPoints, sortBy = "label") {
    if (sortBy !== "label") return { points, reason: "sort" };
    const value = emptyBucketValue(fn);
    const filled = [];
    let previous, direction, inserted = 0;
    for (const point of points) {
        const current = point.label?.slice(0, 10);
        if (previous && current && previous !== current) {
            const step = current > previous ? 1 : -1;
            if (direction && step !== direction) return { points, reason: "sort" };
            direction = step;
            for (let day = adjacent(previous, unit, weekStart, step);
                step > 0 ? day < current : day > current;
                day = adjacent(day, unit, weekStart, step)) {
                if (points.length + ++inserted > maxPoints) return { points, reason: "limit" };
                filled.push({ label: day, value });
            }
        }
        filled.push(point);
        if (current) previous = current;
    }
    return { points: inserted ? filled : points, reason: null };
}
