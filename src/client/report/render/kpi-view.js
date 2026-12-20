import { h } from "preact";
import { mount } from "../../core/preact-mount.js";
import { kpi as styles } from "../../.generated/styles.js";
import { emptyMessage } from "../embedding.js";
import { activeShapeLocation, sameColumn } from "../state.js";
import { metricLabel } from "./chart-view.js";
import { formatForColumn } from "./column-renderers.js";
import { formatValue, hasFraction } from "./format.js";

/** Displays the validated aggregate row using the edited view's metric order, labels and masks. */
export function KpiView({ w, result }) {
    if (!result.rows.length) return h("div", { class: "ir-chart-empty" }, emptyMessage(w));
    const display = Object.assign(Object.create(w), { doc: result.document, lastResult: result });
    const shape = activeShapeLocation(result.document, "chart").composable;
    const row = result.rows[0];
    return h("dl", { class: styles.tiles }, shape.values.map(metric => {
        const column = result.columns.find(c => sameColumn(c.name, metric.id));
        if (!column) return null;
        const value = row[column.name];
        const mask = formatForColumn(display, column)?.mask;
        return h("div", { key: metric.id },
            h("dt", {}, metricLabel(display, metric)),
            h("dd", {}, formatValue(value, column.type, hasFraction(value), mask, display)));
    }));
}

/** Mounts tiles in a dedicated child of the shared chart surface. */
export function renderKpiView(w, container) {
    const root = container.ownerDocument.createElement("div");
    container.replaceChildren(root);
    mount(w, root, h(KpiView, { w, result: w.lastResult }));
}
