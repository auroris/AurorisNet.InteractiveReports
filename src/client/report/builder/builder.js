import { h } from "preact";
import { cloneReportJson } from "../../../shared/report-json.js";
import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";
import { builder as styles } from "../../.generated/styles.js";
import { openDialog } from "../../core/dialog.js";
import { mount } from "../../core/preact-mount.js";
import { errorLines } from "../../core/api.js";
import { CalendarFields } from "../calendar/fields.js";
import { Calendar } from "../calendar/view.js";
import { canRenderChart } from "../render/chart-view.js";
import { KpiView } from "../render/kpi-view.js";
import { activeShapeLocation, modeOf, nextTableId } from "../state.js";
import { featureEnabled } from "../schema.js";
import { shapeInputColumns, structuralTableColumns } from "../table.js";
import { Gallery, entries } from "./gallery.js";
import { ChartFields } from "./chart-fields.js";
import { draftFrom, fieldMessages, isPointChart, ready, switchType, writeView } from "./draft.js";

/** Owns the Chart.js instance and releases its observers when a preview is superseded or closed. */
function ChartPreview({ w, result, onCount }) {
    const container = useRef(null);
    const [error, setError] = useState(null);
    useLayoutEffect(() => {
        const controller = new AbortController();
        let chart;
        w.drawPreviewChart(container.current, result, controller.signal, count => onCount(result, count)).then(instance => {
            if (controller.signal.aborted) instance?.destroy();
            else chart = instance;
        }).catch(reason => { if (!controller.signal.aborted) setError(reason); });
        return () => { controller.abort(); chart?.destroy(); };
    }, [w, result, onCount]);
    return error ? h("p", { role: "status" }, errorLines(error, w).join(" ")) : h("div", { ref: container });
}

/** Mounts one visualization editor in the report's existing, independently disposable dialog. */
export function visualizationBuilder(w, mode, target) {
    const chartColumns = shapeInputColumns(w, target.location, target.baseTableId);
    const calendarColumns = mode === "calendar" && target.location
        ? structuralTableColumns(w, target.location.tableId) : chartColumns;
    const fields = type => type === "calendar" ? calendarColumns : chartColumns;
    let working = draftFrom(mode, target.location?.composable, fields(mode));
    // A saved point chart can use one numeric column twice or aggregate counts from text columns.
    const savedPoint = target.location && isPointChart(working.type) && featureEnabled(w, "chart");
    const available = entries.filter(entry => entry.available(w, fields(entry.id)));
    if (!savedPoint && !available.some(entry => entry.id === working.type))
        working = switchType(working, available[0]?.id ?? "");
    const canSubmit = draft => !!draft.type && ready(draft, fields(draft.type));
    function Editor({ id }) {
        const [draft, setDraft] = useState(working);
        const [request, setRequest] = useState(null);
        const [preview, setPreview] = useState({});
        const controller = useRef(null);
        const onCount = useCallback((result, count) => {
            setPreview(current => current.result === result ? { ...current, count } : current);
        }, []);
        const manual = w.schema.visualizationPreview === "manual";
        const kind = draft.type === "calendar" ? "calendar" : "chart";
        const table = target.location?.tableId ?? nextTableId(w.doc, kind);
        const path = `tables.${table}.composables[${target.location?.composableIndex ?? 0}]`;
        const update = next => {
            controller.current?.abort();
            working = next;
            setPreview({});
            setDraft(next);
        };
        useLayoutEffect(() => {
            if (!canSubmit(draft) || (manual && request?.draft !== draft)) return;
            const ctrl = new AbortController();
            controller.current = ctrl;
            const run = async () => {
                setPreview({ busy: true });
                try {
                    const doc = cloneReportJson(w.doc);
                    writeView(doc, draft, target, fields(draft.type));
                    const result = await w.previewQuery(doc, ctrl.signal);
                    if (!ctrl.signal.aborted) setPreview({ result });
                } catch (error) {
                    if (!ctrl.signal.aborted) setPreview({ error });
                }
            };
            let timer;
            if (manual) void run();
            else timer = setTimeout(run, 400);
            return () => { clearTimeout(timer); ctrl.abort(); };
        }, [draft, request]);
        const groups = Object.entries(preview.error?.validation ?? {});
        const ids = Object.fromEntries(groups.map(([field], i) => [field, [id + "-error-" + i]]));
        const validity = field => {
            const messages = fieldMessages(ids, path, field);
            return messages.length ? { "aria-invalid": "true", "aria-describedby": messages.join(" ") } : {};
        };
        const result = preview.result;
        const resultMode = result && modeOf(result.document);
        const shape = resultMode === "chart" && activeShapeLocation(result.document, "chart")?.composable;
        const kpi = shape?.type?.toLowerCase() === "kpi";
        const kpiRenderable = kpi && canRenderChart({ doc: result.document, lastResult: result });
        return h("div", { class: styles.builder },
            h(Gallery, { w, visible: available, type: draft.type, validity, onChange: type => update(switchType(draft, type)) }),
            draft.type && h(draft.type === "calendar" ? CalendarFields : ChartFields, { w, columns: fields(draft.type),
                value: draft, onChange: update, validity }),
            h("section", { class: styles.preview, "aria-label": w.t("builder.preview"), "aria-busy": String(!!preview.busy) },
                h("header", {}, h("strong", {}, w.t("builder.preview")),
                    manual && h("button", { type: "button", class: "ir-btn", disabled: !canSubmit(draft),
                        onClick: () => { controller.current?.abort(); setRequest({ draft }); } }, w.t("builder.preview"))),
                h("div", { role: "status", "aria-live": "polite" }, preview.busy ? w.t("builder.loading")
                    : preview.error ? groups.length ? groups.map(([key, messages], i) =>
                        h("p", { id: id + "-error-" + i, key }, messages.join(" "))) : errorLines(preview.error, w).join(" ")
                    : resultMode === "calendar" ? w.t("calendar.entries", { count: result.rows.length })
                    : kpi ? w.t("builder.tiles", { count: kpiRenderable && result.rows.length ? shape.values.length : 0 })
                    : resultMode === "chart" && preview.count != null ? w.t("builder.points", { count: preview.count }) : null),
                resultMode === "calendar" && h(Calendar, { w, result, preview: true }),
                kpiRenderable && h(KpiView, { w, result }),
                resultMode === "chart" && !kpi && h(ChartPreview, { w, result, onCount })));
    }
    openDialog({ owner: w, title: w.t("builder.title"), width: "64rem",
        build: (body, dialog) => mount(w, body, h(Editor, { id: dialog.root.getAttribute("aria-labelledby") })),
        onApply: dialog => {
            if (!canSubmit(working)) {
                const missing = [...dialog.body.querySelectorAll("[required]")].find(control => !control.value);
                missing?.focus();
                missing?.reportValidity();
                return false;
            }
            return w.apply(doc => writeView(doc, working, target, fields(working.type)));
        },
    });
}
