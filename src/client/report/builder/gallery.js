import { h } from "preact";
import { useRef } from "preact/hooks";
import { featureEnabled } from "../schema.js";
import { builder as styles } from "../../.generated/styles.js";

const chart = w => featureEnabled(w, "chart");
const point = (w, columns) => chart(w) && columns.filter(c => c.type === "number").length >= 2;
export const entries = [
    { id: "bar", labelKey: "builder.bar", icon: "M2 2h10v3H2z M2 7h7v3H2z M2 12h12v3H2z", available: chart },
    { id: "column", labelKey: "builder.column", icon: "M2 7h3v7H2z M7 2h3v12H7z M12 5h3v9h-3z", available: chart },
    { id: "line", labelKey: "builder.line", icon: "m1 12 5-6 3 2 5-6 1 1-6 7-3-2-4 5z", available: chart },
    { id: "area", labelKey: "builder.area", icon: "m1 12 5-6 3 2 6-6v12H1z", available: chart },
    { id: "pie", labelKey: "builder.pie", icon: "M8 1v7h7a7 7 0 1 1-7-7z M10 1a6 6 0 0 1 5 5h-5z", available: chart },
    { id: "donut", labelKey: "builder.donut", icon: "M8 1a7 7 0 1 1 0 14A7 7 0 0 1 8 1zm0 4a3 3 0 1 0 0 6 3 3 0 0 0 0-6z", available: chart },
    { id: "scatter", labelKey: "builder.scatter", icon: "M1 1h1v13h13v1H1z M4 9h2v2H4z M7 5h2v2H7z M11 7h2v2h-2z M13 2h2v2h-2z", available: point },
    { id: "bubble", labelKey: "builder.bubble", icon: "M1 1h1v13h13v1H1z M6 7a2 2 0 1 1 0 4 2 2 0 0 1 0-4z M11 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6z", available: point },
    { id: "kpi", labelKey: "builder.kpi", icon: "M1 3h6v10H1z M9 3h6v10H9z M2 5v2h4V5z M10 5v2h4V5z", available: chart },
    { id: "calendar", labelKey: "calendar.label", icon: "M1 3h14v12H1z M3 6v7h10V6z M4 1h2v3H4z M10 1h2v3h-2z",
        available: (w, columns) => featureEnabled(w, "calendar") && columns.some(c => c.type === "date") },
];

/** A keyboard-selectable gallery. The first entry is tabbable when the saved type is unavailable. */
export function Gallery({ w, visible, type, onChange, validity }) {
    const group = useRef(null);
    const index = Math.max(0, visible.findIndex(entry => entry.id === type));
    const keyDown = event => {
        const forward = ["ArrowRight", "ArrowDown"].includes(event.key);
        const back = ["ArrowLeft", "ArrowUp"].includes(event.key);
        if (!forward && !back && !["Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1
            : (index + (forward ? 1 : -1) + visible.length) % visible.length;
        onChange(visible[next].id);
        group.current.querySelectorAll('[role="radio"]')[next].focus();
    };
    return h("div", { ref: group, role: "radiogroup", "aria-label": w.t("builder.type"), class: styles.gallery, onKeyDown: keyDown, ...validity("type") },
        visible.map((entry, i) => h("button", { key: entry.id, type: "button", role: "radio", "aria-checked": type === entry.id,
            tabIndex: i === index ? 0 : -1, class: entry.id === "calendar" ? styles.calendarChoice : undefined,
            onClick: () => onChange(entry.id) },
        h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": "true", fill: "currentColor" },
            h("path", { d: entry.icon, "fill-rule": "evenodd" })), w.t(entry.labelKey))));
}
