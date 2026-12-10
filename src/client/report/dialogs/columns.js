// Column presentation dialogs: which columns display and in what order (Select Columns
// shuttle), what a column's heading says (Rename), and the per-column settings dialog
// (visibility, alignment, format mask, styling). All three follow the active table's terminal
// context. A shape composable does not select a different presentation implementation.

import { createRef, h } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";
import { columnDialogs as styles } from "../../.generated/styles.js";
import { mount } from "../../core/preact-mount.js";
import { ColorPick, ColumnSelect, Field } from "../components/fields.js";
import { openDialog } from "../../core/dialog.js";
import { featureEnabled, typeOf } from "../schema.js";
import { structuralTableColumns, tableContext, visibleTableColumnNames } from "../table.js";
import { lookupValue, sameColumn, setMapEntry } from "../state.js";
import { colOptions } from "./parts.js";
import { MAX_MASK_LENGTH, maskIsValid, masksFor } from "../render/format.js";
import { formatForColumn, renderColumnValue } from "../render/column-renderers.js";
import { columnClasses } from "../classes.js";
import { presentationStyle } from "../render/presentation.js";

/**
 * Opens the active table's two-list visibility and display-order editor.
 *
 * @param {object} w - The report controller whose active table supplies terminal columns and selection state.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; its shuttle controls move or reorder selected columns, and applying stores the ordered visible names and runs the report.
 */
export function columnsDialog(w) {
    if (!w.doc || !featureEnabled(w, "columns")) return;
    const ctx = tableContext(w);
    const universe = ctx.columns;
    const byName = new Map(universe.map(c => [c.name, c]));
    const visible = visibleTableColumnNames(ctx, w);
    let shown = visible.filter(n => byName.has(n));
    let hidden = universe.map(c => c.name).filter(n => !shown.includes(n));
    const shownList = createRef(), hiddenList = createRef();
    let body;
    let selected = new Set();

    // Reordering both lists retains the native selection on moved and unmoved options.
    const readSelection = () => {
        selected = new Set([hiddenList, shownList].flatMap(ref => Array.from(ref.current.selectedOptions, o => o.value)));
    };
    const move = (show, all = false) => {
        readSelection();
        const from = show ? hidden : shown;
        const picked = from.filter(n => all || selected.has(n));
        const remaining = from.filter(n => !picked.includes(n));
        if (show) { hidden = remaining; shown = [...shown, ...picked]; }
        else { shown = remaining; hidden = [...hidden, ...picked]; }
        draw();
    };
    const nudge = delta => {
        readSelection();
        const ordered = delta < 0 ? [...shown] : [...shown].reverse();
        for (const name of ordered) {
            const index = shown.indexOf(name), next = index + delta;
            if (selected.has(name) && next >= 0 && next < shown.length && !selected.has(shown[next]))
                [shown[index], shown[next]] = [shown[next], name];
        }
        draw();
    };
    const listbox = (label, names, ref) => h("label", { class: styles.column },
        h("span", { class: styles.heading }, w.t(label)),
        h("select", { ref, multiple: true, size: 12, class: styles.list }, names.map(name => {
            const col = byName.get(name);
            return h("option", { key: name, value: name, selected: selected.has(name) }, col.computed ? `ƒ ${col.label}` : col.label);
        })));
    const button = (text, key, onClick) => h("button", { type: "button", class: "ir-btn", title: w.t(key), onClick }, text);
    const draw = () => mount(w, body, h("div", { class: styles.shuttle },
        listbox("columns.doNotDisplay", hidden, hiddenList),
        h("div", { class: styles.buttons },
            button("›", "columns.displaySelected", () => move(true)),
            button("‹", "columns.hideSelected", () => move(false)),
            button("»", "columns.displayAll", () => move(true, true)),
            button("«", "columns.hideAll", () => move(false, true))),
        listbox("columns.displayInReport", shown, shownList),
        h("div", { class: styles.buttons },
            button("↑", "columns.moveUp", () => nudge(-1)), button("↓", "columns.moveDown", () => nudge(1)))));
    openDialog({
        owner: w, title: w.t("columns.selectTitle"), width: "34rem",
        build: container => { body = container; draw(); },
        onApply: () => {
            const names = [...shown];
            if (!names.length) throw new Error(w.t("columns.displayAtLeastOne"));
            return w.apply(d => ctx.edit(d, "select", node => { node.columns = names; }));
        },
    });
}

/**
 * Per-column settings: visibility, alignment, format mask, and constrained inline styling. Nothing
 * here is a second source of truth. The Visible checkbox writes the same Select node the shuttle owns
 * (re-shown columns append to the end), and everything else lives in the table's terminal Formats
 * node, one compact entry per column. Edits buffer per column, so several columns can be configured in
 * one visit.
 *
 * @param {object} w - The report controller whose active columns, formats, selection, data samples, and apply pipeline are used.
 * @param {string|undefined} initialCol - The column to preselect, or the first visible/available column by default.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog, registers staged-preview handlers, and on apply may replace format and selection entries and run the report.
 */
export function columnSettingsDialog(w, initialCol) {
    if (!w.doc || !featureEnabled(w, "columnSettings")) return;
    const ctx = tableContext(w);
    const universe = ctx.columns;
    const byName = new Map(universe.map(c => [c.name, c]));
    // Resolves terminal column types before falling back to the definition-input schema.
    const columnType = name => byName.get(name)?.type ?? typeOf(w, name);
    const originallyVisible = visibleTableColumnNames(ctx, w);
    const canHide = featureEnabled(w, "columns");
    // Reads the active table's owner-local format map from a particular document snapshot.
    const formatsOf = d => ctx.node(d, "formats")?.formats ?? {};
    const staged = new Map();

    const options = colOptions(w, { columns: universe }).map(({ value, label }) => ({ name: value, label }));

    // Saved documents may key formats or source columns under different casing than the live
    // schema; resolve everything to canonical names so the staged edits and the final write
    // land on one entry.
    const canonicalName = value => universe.find(c => sameColumn(c.name, value))?.name;
    // Returns a staged value or seeds one from owner-local format, safe inherited mask, and visibility.
    const settingsFor = name => {
        if (staged.has(name)) return staged.get(name);
        // Inheritance rule: seed a new local entry from the effective composed format. Otherwise
        // toggling one style on a synthetic metric would replace and silently discard its
        // inherited scalar mask. Renderer/style state is owner-local.
        const fmt = lookupValue(formatsOf(w.doc), name)
            ?? formatForColumn(w, byName.get(name) ?? { name })
            ?? {};
        const displayAs = typeof fmt.displayAs === "string" ? fmt.displayAs.toLowerCase() : "";
        return {
            visible: originallyVisible.includes(name),
            // Invariant: definition-authored action renderers are not editable here (the select
            // offers Text/Link/Image), but they must survive an unrelated restyle.
            action: displayAs === "action" ? { command: fmt.command, keyColumn: fmt.keyColumn } : null,
            displayAs: ["link", "image"].includes(displayAs) ? displayAs : null,
            urlColumn: canonicalName(fmt.urlColumn) ?? name,
            textColumn: canonicalName(fmt.textColumn) ?? name,
            mask: fmt.mask ?? null,
            align: fmt.align ?? null,
            bold: !!fmt.bold,
            italic: !!fmt.italic,
            fg: fmt.fg ?? null,
            bg: fmt.bg ?? null,
            classes: Array.isArray(fmt.classes) ? fmt.classes.join(" ") : "",
        };
    };

    // Chooses a non-null result value or a type-appropriate fallback for live preview.
    const sampleFor = (name, type) => {
        const fromData = w.lastResult?.rows?.map(r => r[name]).find(v => v !== null && v !== undefined);
        if (fromData !== undefined) return fromData;
        return type === "number" ? 1234567.891
            : type === "date" ? "2026-08-07T14:30:00"
            : type === "bool" ? true
            : w.t("columns.sampleText");
    };

    let active = initialCol ?? originallyVisible[0] ?? universe[0]?.name ?? "";
    let draft = settingsFor(active);
    let body;
    const read = () => ({ ...draft, mask: draft.mask?.trim() || null, classes: draft.classes.trim() });
    const set = (key, value) => { draft = { ...draft, [key]: value }; draw(); };
    const switchColumn = name => {
        staged.set(active, read());
        active = name;
        draft = settingsFor(name);
        draw();
    };

    // Preact owns the preview element. The shared cell renderer owns its contents.
    function Preview({ settings, type }) {
        const ref = useRef(null);
        useLayoutEffect(() => {
            const sampleRow = { ...(w.lastResult?.rows?.[0] ?? {}) };
            sampleRow[settings.urlColumn] ??= "https://example.com/example";
            sampleRow[settings.textColumn] ??= sampleFor(settings.textColumn, columnType(settings.textColumn));
            sampleRow[active] ??= sampleFor(active, type);
            ref.current.replaceChildren(renderColumnValue(w, sampleRow, { name: active, type }, true, settings));
        });
        return h("div", { ref, class: [styles.preview, ...columnClasses(settings.classes)].join(" "),
            style: presentationStyle(settings, { defaultAlign: type === "number" ? "right" : "" }) });
    }

    const columnField = (label, value, onChange) => h(Field, { label: w.t(label) },
        h(ColumnSelect, { columns: options, value, onChange, "aria-label": w.t(label) }));
    const select = (key, value, choices, onChange, className = "") => h(Field, { label: w.t(key) },
        h("select", { class: "ir-select " + className, value: value ?? "", "aria-label": w.t(key),
            onChange: event => onChange(event.currentTarget.value) },
            choices.map(([token, label]) => h("option", { key: token, value: token }, label))));
    const check = (key, label) => h("label", { class: "ir-checkline" },
        h("input", { type: "checkbox", checked: draft[key], onChange: event => set(key, event.currentTarget.checked) }), w.t(label));
    const draw = () => {
        const s = read();
        const type = columnType(active);
        const presets = masksFor(type, w);
        const maskOk = maskIsValid(type, s.mask, w);
        const maskHidden = !presets.length || s.displayAs === "image" || (s.displayAs === "link" && s.textColumn !== active);
        mount(w, body, h("div", { class: styles.settings },
            columnField("common.column", active, switchColumn),
            canHide && check("visible", "columns.visible"),
            select("columns.displayAs", draft.displayAs, [["", w.t("columns.textDefault")], ["link", w.t("columns.link")],
                ["image", w.t("columns.image")]], v => set("displayAs", v), styles.displayAs),
            h("div", { class: styles.urlOnly }, columnField("columns.urlColumn", draft.urlColumn, v => set("urlColumn", v))),
            h("div", { class: styles.textOnly }, columnField("columns.linkTextColumn", draft.textColumn, v => set("textColumn", v))),
            select("columns.alignment", draft.align, [["", w.t("common.default")],
                ...["left", "center", "right"].map(v => [v, w.t("columns." + v)])], v => set("align", v)),
            h("div", { hidden: maskHidden },
                h(Field, { label: w.t("columns.formatMask") }, h("input", { type: "text", class: "ir-input " + styles.mask,
                    maxLength: MAX_MASK_LENGTH, spellcheck: false, autoComplete: "off",
                    "aria-label": w.t("columns.formatMask"), placeholder: w.t("columns.maskPlaceholder"),
                    value: draft.mask ?? "", onInput: event => set("mask", event.currentTarget.value) })),
                select("columns.maskPreset", presets.some(p => p.value === s.mask) ? s.mask : "",
                    [["", w.t("columns.maskCustom")], ...presets.map(p => [p.value, `${p.value} · ${p.example}`])],
                    v => { if (v) set("mask", v); }, styles.mask),
                h("p", { class: "ir-dialog-note " + styles.hint + (maskOk ? "" : " " + styles.invalid) },
                    w.t(maskOk ? "columns.maskNote" : "columns.maskInvalid"))),
            h("div", { class: styles.checklines }, check("bold", "common.bold"), check("italic", "common.italic")),
            h("div", { class: "ir-colors" },
                h(ColorPick, { w, label: w.t("columns.textColor"), value: draft.fg, fallback: "#9f1239", onChange: v => set("fg", v) }),
                h(ColorPick, { w, label: w.t("common.background"), value: draft.bg, fallback: "#fff3cd", onChange: v => set("bg", v) })),
            h(Field, { label: w.t("columns.cssClasses") }, h("input", { type: "text", class: "ir-input", maxLength: 500,
                placeholder: w.t("columns.cssPlaceholder"), value: draft.classes, onInput: event => set("classes", event.currentTarget.value) })),
            h("p", { class: "ir-dialog-note" }, w.t("columns.cssNote")),
            h(Field, { label: w.t("columns.preview") }, h(Preview, { settings: s, type }))));
    };
    openDialog({
        owner: w, title: w.t("columns.settingsTitle"), width: "26rem",
        build: container => { body = container; draw(); },
        onApply: () => {
            staged.set(active, read());

            let columns = [...originallyVisible];
            let visibilityChanged = false;
            if (canHide) {
                for (const [name, s] of staged) {
                    const visible = columns.includes(name);
                    if (s.visible && !visible) { columns.push(name); visibilityChanged = true; }
                    else if (!s.visible && visible) { columns = columns.filter(n => n !== name); visibilityChanged = true; }
                }
                if (!columns.length) throw new Error(w.t("columns.displayAtLeastOne"));
            }

            return w.apply(d => {
                ctx.edit(d, "formats", node => {
                    const formats = node.formats ??= {};
                    for (const [name, s] of staged) {
                        const entry = {};
                        if (s.mask) entry.mask = s.mask;
                        if (s.align) entry.align = s.align;
                        if (s.bold) entry.bold = true;
                        if (s.italic) entry.italic = true;
                        if (s.fg) entry.fg = s.fg;
                        if (s.bg) entry.bg = s.bg;
                        if (s.displayAs) {
                            entry.displayAs = s.displayAs;
                            entry.urlColumn = s.urlColumn || name;
                            if (s.displayAs === "link") entry.textColumn = s.textColumn || name;
                        } else if (s.action) {
                            entry.displayAs = "action";
                            if (s.action.command) entry.command = s.action.command;
                            if (s.action.keyColumn) entry.keyColumn = s.action.keyColumn;
                        }
                        const classes = columnClasses(s.classes, { strict: true, context: w });
                        if (classes.length) entry.classes = classes;
                        setMapEntry(formats, name, Object.keys(entry).length ? entry : undefined);
                    }
                });
                if (visibilityChanged)
                    ctx.edit(d, "select", node => { node.columns = columns; });
            });
        },
    });
}

// Invariant: column headings only. A computed column owned by the active editor node keeps its
// heading on that rule; every other heading writes the same terminal labels composable,
// regardless of the shape that produced the table.
/**
 * Opens the editor that changes a column's report-specific display label.
 *
 * @param {object} w - The report controller whose active table and label channels will be edited.
 * @param {string} col - The terminal column identifier to rename.
 * @returns {void} No value.
 *
 * Side effects: opens a dialog; applying updates a computed rule label or terminal label-map entry and runs the report.
 */
export function renameDialog(w, col) {
    const ctx = tableContext(w);
    const computedRule = (ctx.node(w.doc, "compute")?.computed ?? [])
        .find(c => sameColumn(c.id, col));
    const column = ctx.columns.find(c => sameColumn(c.name, col));
    const structuralColumn = structuralTableColumns(w)
        .find(c => sameColumn(c.name, col));
    const schemaDefault = computedRule
        ? computedRule.id
        : structuralColumn?.label
            ?? w.schema?.columns?.find(c => sameColumn(c.name, col))?.label
            ?? column?.label
            ?? col;

    const currentOverride = computedRule
        ? computedRule.label ?? ""
        : lookupValue(ctx.node(w.doc, "labels")?.labels, col) ?? "";

    const input = createRef();
    openDialog({
        owner: w, title: w.t("columns.renameTitle"), width: "24rem",
        build: body => mount(w, body, [
            h(Field, { label: w.t("columns.heading") }, h("input", {
                ref: input, class: "ir-input", type: "text", defaultValue: currentOverride, placeholder: schemaDefault,
            })),
            h("p", { class: "ir-dialog-note" }, w.t("columns.renameNote", { column: col, defaultLabel: schemaDefault })),
        ]),
        onApply: () => {
            const label = input.current.value.trim();
            return w.apply(d => {
                const rule = (ctx.node(d, "compute")?.computed ?? [])
                    .find(c => sameColumn(c.id, col));
                if (rule) {
                    rule.label = label || rule.id;
                    return;
                }
                ctx.edit(d, "labels", node => {
                    if (!label || label === schemaDefault) {
                        if (node.labels) setMapEntry(node.labels, col, undefined);
                    } else {
                        setMapEntry(node.labels ??= {}, col, label);
                    }
                });
            });
        },
    });
}
