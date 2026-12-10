import { h } from "preact";
import { calendar as classes } from "../../.generated/styles.js";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { nearestLanguage } from "../../core/localization.js";
import { mount } from "../../core/preact-mount.js";
import { hidePopover, showPopover } from "../../core/popover.js";
import { activeEditLink, substituteEditUrl } from "../render/edit-link.js";
import { anchorClickHandler, dispatchLinkEvent, eventMode } from "../link-events.js";
import { formatValue, parseReportNumber } from "../render/format.js";
import { composedFormats, lookupValue, shapeLocations, terminalComposableLocation } from "../state.js";
import { addDays, eventDates, firstWeekday, hourLayout, localDay, monthLanes, movePeriod, visibleRange, weekOf, weeksOf, weekSegments } from "./layout.js";

/** Keeps the host region when resolving the first weekday, independently of the translation catalog. */
function regionalWeekStart(w, spec) {
    return firstWeekday(spec.weekStart, nearestLanguage(w.host) || w.ownerDocument.documentElement.lang
        || w.ownerDocument.defaultView?.navigator.language || w.locale);
}

/** Resolves the requested interval for the active calendar from the transient anchor. */
export function calendarRange(w, doc) {
    const spec = terminalComposableLocation(doc, "calendar").composable;
    return visibleRange(spec.layout ?? "month", w.calendarAnchor ?? localDay(new Date()), regionalWeekStart(w, spec));
}

/** Renders the active calendar into its dedicated shadow-root slot. */
export function renderCalendar(w) {
    return mount(w, w.els.calendarWrap, h(Calendar, { w, result: w.lastResult }));
}

/** Uses UTC only to format civil integers that already represent the displayed date. */
function dayLabel(locale, day, options) {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
}

/** Returns a localized entry link, event-mode button, or focusable text. */
function Entry({ w, entry, edit, styles, continuation, time, tabIndex = -1 }) {
    const href = edit && substituteEditUrl(edit.urlTemplate, entry.row);
    const detail = () => ({ url: href, row: { ...entry.row } });
    const props = { class: continuation ? `${classes.entry} ${classes.continuation}` : classes.entry, tabIndex, "data-entry": "", title: entry.description,
        "aria-label": entry.description, style: { color: `var(--ir-chart-${entry.color})`, ...styles } };
    let tag = "span";
    if (href && eventMode(edit)) {
        tag = "button";
        Object.assign(props, { type: "button", onClick: () => dispatchLinkEvent(w, "ir-edit", detail()) });
    } else if (href) {
        tag = "a";
        Object.assign(props, { href, target: edit.target, rel: edit.target?.toLowerCase() === "_blank" ? "noopener" : undefined,
            onClick: anchorClickHandler(w, "ir-edit", detail) });
    }
    return h(tag, props, h("span", {}, time && time + " ", entry.label));
}

/** Shows overflow entries in the same shadow root as their day. */
function More({ w, entries, edit }) {
    const popup = useRef(null);
    const trigger = useRef(null);
    const [open, setOpen] = useState(false);
    useLayoutEffect(() => {
        if (!open) return;
        showPopover(popup.current, { source: trigger.current });
        popup.current.querySelector("[data-entry]")?.focus();
    }, [open]);
    const close = () => {
        hidePopover(popup.current);
        setOpen(false);
        trigger.current.focus();
    };
    const label = w.t("calendar.more", { count: entries.length });
    return h("div", {}, h("button", { type: "button", ref: trigger, tabIndex: -1, "data-more": "",
        class: classes.more, "aria-haspopup": "dialog", "aria-expanded": open, onClick: () => setOpen(true) }, label),
    open && h("div", { ref: popup, popover: "auto", role: "dialog", "aria-label": label, class: classes.popup,
        onToggle: event => { if (event.newState === "closed") setOpen(false); },
        onKeyDown: event => {
            if (event.key === "Escape") {
                event.preventDefault(); event.stopPropagation();
                close();
                trigger.current.closest("[data-day]").focus();
            }
        } }, entries.map(entry => h(Entry, { key: entry.id, w, entry, edit, tabIndex: 0 })),
        h("button", { type: "button", class: "ir-btn", onClick: close }, w.t("common.close"))));
}

/** Displays month segments in three lanes shared by neighboring cells. */
function MonthEntries({ w, monthDay, edit }) {
    return h("div", { class: classes.lanes }, monthDay.lanes.map((cell, lane) =>
        cell && h(Entry, { w, entry: cell.entry, edit, key: cell.entry.id, continuation: !!cell.first,
            styles: { gridRow: lane + 1, width: cell.span > 1 ? `calc(${cell.span * 100}% + ${cell.span - 1}px)` : undefined } })),
    monthDay.overflow.length > 0 && h(More, { w, edit, entries: monthDay.overflow }));
}

/** Places timed events next to overlapping events in a 24-hour column. */
function WeekEntries({ w, segments, edit, allDayRows }) {
    const entries = segments.map(s => s.entry);
    return h("div", {},
        h("div", { class: classes.allDay, style: { minHeight: (1.6 * (1 + allDayRows)) + "em" } },
            h("small", {}, w.t("calendar.allDay")), entries.filter(e => !e.timed).map(entry => h(Entry, { key: entry.id, w, entry, edit }))),
        h("div", { class: classes.hours },
            Array.from({ length: 24 }, (_, hour) => h("span", { class: classes.hour, "aria-hidden": "true", key: hour },
                String(hour).padStart(2, "0") + ":00")),
            hourLayout(entries.filter(e => e.timed)).map(({ entry, column, until, columns }) =>
                h(Entry, { key: entry.id, w, entry, edit, time: entry.startTime, styles: { position: "absolute",
                    top: (entry.time / 14.4) + "%", height: ((until - entry.time) / 14.4) + "%",
                    insetInlineStart: (column * 100 / columns) + "%", width: (100 / columns) + "%" } }))));
}

/** Builds a month grid, timed week or chronological list from a bounded result. */
export function Calendar({ w, result, preview = false }) {
    const spec = terminalComposableLocation(result.document, "calendar")?.composable;
    const root = useRef(null);
    const focusAfter = useRef(null);
    const [loading, setLoading] = useState(false);
    const today = localDay(new Date());
    const anchor = w.calendarAnchor ?? today;
    const [focusDay, setFocusDay] = useState(anchor);
    useLayoutEffect(() => {
        if (!focusAfter.current) return;
        const day = focusAfter.current;
        focusAfter.current = null;
        setFocusDay(day);
        root.current?.querySelector(`[data-day="${day}"]`)?.focus();
    }, [result]);
    if (!spec) return null;
    const layout = spec.layout ?? "month", first = regionalWeekStart(w, spec);
    const range = result.document.range ?? visibleRange(layout, anchor, first);
    const weeks = weeksOf(range);
    const active = focusDay >= range.from && focusDay < range.to ? focusDay : range.from;
    const fullDay = day => dayLabel(w.locale, day, { dateStyle: "full" });
    const period = layout === "week"
        ? w.t("calendar.interval", { from: fullDay(range.from), to: fullDay(addDays(range.to, -1)) })
        : dayLabel(w.locale, anchor, { month: "long", year: "numeric" });
    const formats = composedFormats(result.document);
    const role = field => result.columns.find(c => c.name.toLowerCase() === spec[field]?.toLowerCase());
    const start = role("start"), end = role("end"), title = role("title"), category = role("category");
    const edit = preview || shapeLocations(result.document).length ? null : activeEditLink(w, "grid");
    const formatted = (row, col) => formatValue(row[col.name], col.type, false, lookupValue(formats, col.name)?.mask, w);
    const groups = category ? [...new Set(result.rows.map(row => row[category.name]))]
        .sort((a, b) => a === b ? 0 : a == null ? -1 : b == null ? 1
            : category.type === "number" ? parseReportNumber(a).cmp(parseReportNumber(b)) : a < b ? -1 : 1) : [];
    const colors = new Map(groups.map((value, i) => [value, i % 8 + 1]));
    const entries = result.rows.flatMap((row, id) => {
        const dates = eventDates(row[start.name], end && row[end.name]);
        if (!dates) return [];
        const group = category && formatted(row, category);
        const label = formatted(row, title);
        const description = [label, group, row[start.name], end && row[end.name]].filter(Boolean).join(" · ");
        return [{ ...dates, id, row, label, description, color: category ? colors.get(row[category.name]) : 1 }];
    });
    const partial = Number(result.totalRows) > result.rows.length;
    const unknown = day => partial && day > entries.at(-1)?.start;
    async function navigate(day, nextLayout = layout) {
        if (loading || preview) return;
        const previous = w.calendarAnchor;
        w.calendarAnchor = day;
        const priorResult = w.lastResult;
        focusAfter.current = day;
        setLoading(true);
        try {
            if (nextLayout === layout) {
                const accepted = await w.runQuery({ source: "refresh" });
                if (!accepted && w.calendarAnchor === day) w.calendarAnchor = previous;
            } else {
                await w.apply(doc => { terminalComposableLocation(doc, "calendar").composable.layout = nextLayout; });
                if (w.lastResult === priorResult && w.calendarAnchor === day) w.calendarAnchor = previous;
            }
        } catch (error) {
            w.calendarAnchor = previous;
            if (nextLayout !== layout) w.showError(error);
        } finally {
            focusAfter.current = null;
            setLoading(false);
        }
    }
    function focusDate(day) {
        if (day < range.from || day >= range.to) { void navigate(day); return; }
        setFocusDay(day);
        root.current.querySelector(`[data-day="${day}"]`)?.focus();
    }
    function keyboard(event) {
        const cell = event.target.closest("[data-day]");
        if (!cell || event.target.closest("[popover]")) return;
        const day = cell.dataset.day;
        const controls = [...cell.querySelectorAll("[data-entry], [data-more]")].filter(el => !el.closest("[popover]"));
        if (event.target !== cell) {
            if (event.key === "Escape") { event.preventDefault(); cell.focus(); }
            if (event.key === "Tab" && controls.length) {
                event.preventDefault();
                controls[(controls.indexOf(event.target) + (event.shiftKey ? -1 : 1) + controls.length) % controls.length].focus();
            }
            return;
        }
        const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
        if (event.key in offsets) focusDate(addDays(day, offsets[event.key]));
        else if (event.key === "Home") focusDate(weekOf(day, first));
        else if (event.key === "End") focusDate(addDays(weekOf(day, first), 6));
        else if (event.key === "PageDown" || event.key === "PageUp") void navigate(movePeriod(anchor, layout, event.key === "PageDown" ? 1 : -1, day));
        else if (event.key === "Enter") controls[0]?.focus();
        else return;
        event.preventDefault();
    }
    const dayProps = day => ({ key: day, "data-day": day, tabIndex: active === day ? 0 : -1,
        "aria-label": fullDay(day), "aria-current": day === today ? "date" : undefined });
    const notLoaded = day => unknown(day) && h("small", {}, w.t("calendar.notLoaded"));
    const button = (label, action, pressed) => h("button", { type: "button", class: "ir-btn", disabled: loading,
        onClick: action, "aria-pressed": pressed }, w.t("calendar." + label));
    return h("section", { ref: root, class: classes.calendar, "aria-label": w.t("calendar.label"),
        inert: preview, onKeyDown: preview ? undefined : keyboard, onFocusIn: event => {
            const cell = event.target.closest("[data-day]");
            if (cell) setFocusDay(cell.dataset.day);
        } },
    h("header", {}, !preview && h("div", { class: classes.buttons },
        button("previous", () => navigate(movePeriod(anchor, layout, -1, active))), button("today", () => navigate(today)),
        button("next", () => navigate(movePeriod(anchor, layout, 1, active)))),
        h("h3", { "aria-live": "polite", "aria-atomic": "true" }, loading ? w.t("calendar.loading") : period),
        !preview && h("div", { class: classes.buttons }, ["month", "week", "list"].map(value => button(value, () => navigate(active, value), layout === value)))),
    partial && h("p", { class: "ir-banner ir-banner-warn" }, w.t("calendar.truncated", { count: entries.length, total: Number(result.totalRows) })),
    layout === "list" ? h("div", { class: classes.list }, weeks.flat().map(day => {
        const matches = entries.filter(e => e.start <= day && e.end >= day);
        return h("section", dayProps(day), h("h4", {}, fullDay(day)), notLoaded(day),
            matches.map(entry => h(Entry, { key: entry.id, w, edit, entry, tabIndex: 0 })));
    })) : h("table", { role: "grid", "aria-label": period, class: classes.grid },
        h("thead", {}, h("tr", {}, weeks[0].map(day => h("th", { key: day, scope: "col" },
            dayLabel(w.locale, day, { weekday: "short" }))))),
        h("tbody", {}, weeks.map(week => {
            const segments = weekSegments(entries, week);
            const monthDays = layout === "month" && monthLanes(segments, week);
            const allDayRows = layout === "week" ? Math.max(...week.map(day =>
                segments.filter(s => !s.entry.timed && s.from <= day && s.to >= day).length)) : 0;
            return h("tr", { key: week[0] }, week.map((day, index) => {
                return h("td", { ...dayProps(day), role: "gridcell" },
                    h("time", { dateTime: day }, Number(day.slice(-2))),
                    monthDays ? h(MonthEntries, { w, monthDay: monthDays[index], edit })
                        : h(WeekEntries, { w, segments: segments.filter(s => s.from <= day && s.to >= day), edit, allDayRows }),
                    notLoaded(day));
            }));
        }))),
    groups.length > 0 && h("ul", { class: classes.legend, "aria-label": w.t("calendar.category") },
        groups.map((value, i) => h("li", { key: i, style: { borderInlineStartColor: `var(--ir-chart-${colors.get(value)})` } },
            formatted({ [category.name]: value }, category) || w.t("calendar.none")))),
    h("footer", {}, w.t("calendar.entries", { count: entries.length })));
}
