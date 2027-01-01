// Report widget shell: toolbar (search, view buttons, Actions, the definition's create button,
// and the saved-report select), notice slots, chip strip, table, chart container, and pager. It
// builds `w.els`, the fixed set of mount points every renderer targets, and wires toolbar events
// to the widget and its feature modules.

import { Fragment, h } from "preact";
import { toolbar as styles } from "../.generated/styles.js";
import { Icon, mount } from "../core/preact-mount.js";
import { openViewDialog } from "./dialogs/view.js";
import { featureEnabled } from "./schema.js";
import { SearchForm } from "./search.js";
import { actionsMenuItems, openActionsMenu } from "./menus.js";
import { loadSavedById, refreshSavedSelect, resetToDefault } from "./saved.js";
import { openHelpDialog } from "./help.js";
import { applyCreateButton } from "./create-link.js";
import { DownloadButton } from "./export.js";

/** Refreshes the export label and availability without interrupting an active download. */
export function refreshDownloadButton(w) {
    if (w.els?.downloadWrap)
        mount(w, w.els.downloadWrap, h(DownloadButton, { w, key: w._seq }));
}

/**
 * Creates the report widget's persistent toolbar, banner, content, and paging regions.
 *
 * @param {object} w - The report element whose mount point, localization, actions, and `els` registry are used.
 * @returns {void} No value.
 *
 * Side effects: replaces the widget surface, assigns `w.els`, and registers toolbar handlers.
 */
export function buildSkeleton(w) {
    const els = w.els = {};
    // Other renderers own the contents of these slots for the lifetime of the shell.
    const ref = name => node => { if (node) els[name] = node; };
    if (w.downloadOnly) {
        mount(w, w._mount, h(Fragment, null,
            h("div", { ref: ref("parameters"), hidden: true }),
            h("div", { ref: ref("downloadWrap") }),
            h("div", { ref: ref("errorSlot"), class: "ir-notices", role: "alert", "aria-atomic": "true" })));
        refreshDownloadButton(w);
        return;
    }
    const view = (mode, icon, label) => h("button", {
        type: "button", class: `ir-btn ${styles.view}`, "data-mode": mode,
        title: label, "aria-label": label, "aria-pressed": "false",
        onClick: () => mode === "chart" || mode === "calendar" ? openViewDialog(w, mode) : w.switchView(mode),
    }, h(Icon, { name: icon }));

    mount(w, w._mount, h(Fragment, {},
        h("h2", { ref: ref("heading"), id: "ir-heading", class: "ir-heading", part: "heading", hidden: true }),
        h("div", { ref: ref("parameters"), hidden: true }),
        h("div", { class: "ir-toolbar", part: "toolbar" },
            h(SearchForm, { w, searchRef: ref("search"), formRef: ref("searchWrap") }),
            h("div", { ref: ref("views"), class: styles.views, role: "group", "aria-label": w.t("toolbar.view") },
                view("grid", "grid", w.t("toolbar.grid")), view("groupBy", "group", w.t("toolbar.groupBy")),
                view("pivot", "pivot", w.t("toolbar.pivot")), view("chart", "chart", w.t("toolbar.chart")),
                view("calendar", "calendar", w.t("calendar.label"))),
            h("button", { ref: ref("actionsBtn"), type: "button", class: `ir-btn ${styles.actions}`,
                "aria-haspopup": "menu", "aria-expanded": "false", onClick: event => openActionsMenu(w, event.currentTarget) },
                w.t("toolbar.actions"), h(Icon, { name: "caret" })),
            h("span", { ref: ref("createSlot"), class: styles.create, hidden: true }),
            h("span", { class: "ir-spacer" }),
            h("label", { ref: ref("savedWrap"), class: styles.saved, hidden: true },
                h("span", { class: styles.savedLabel }, w.t("toolbar.savedReport")),
                h("select", { ref: ref("savedSel"), class: `ir-select ${styles.savedSelect}`,
                    onChange: event => {
                        const id = event.currentTarget.value;
                        return id ? loadSavedById(w, id) : resetToDefault(w);
                    } })),
            h("button", { ref: ref("helpBtn"), type: "button", class: `ir-btn ${styles.help}`,
                title: w.t("toolbar.help"), "aria-label": w.t("toolbar.help"), onClick: () => openHelpDialog(w) }, h(Icon, { name: "help" }))),
        h("div", { class: styles.busy }),
        h("div", { class: "ir-notices", part: "notices" },
            h("div", { ref: ref("errorSlot"), role: "alert", "aria-atomic": "true" }),
            h("div", { ref: ref("transientSlot"), role: "status", "aria-live": "polite", "aria-atomic": "true" }),
            h("div", { ref: ref("ignoredSlot"), role: "status", "aria-live": "polite", "aria-atomic": "true" })),
        h("div", { ref: ref("chips"), class: "ir-chips", part: "chips", hidden: true }),
        h("div", { ref: ref("tablewrap"), class: "ir-tablewrap", part: "table-container" },
            // The heading holds the report's title even when it is not shown, and a hidden element may still give a name.
            h("table", { ref: ref("table"), class: "ir-table", part: "table", "aria-labelledby": "ir-heading" })),
        h("div", { ref: ref("chartWrap"), class: "ir-chartwrap", part: "chart-container", hidden: true }),
        h("div", { ref: ref("calendarWrap"), part: "calendar-container", hidden: true }),
        h("div", { ref: ref("pager"), class: "ir-pager", part: "pager" }),
        h("div", { ref: ref("resultStatus"), class: "ir-sr-only", role: "status", "aria-atomic": "true" })));
}

// Invariant: fit the toolbar to the effective control policy once the schema has delivered its
// suggestion and the host's overrides have been applied. The skeleton builds full-width first:
// search bar, per-mode view buttons (the whole group goes when grid is the only choice left),
// the Actions button when no menu entry survives, and the saved-report select. The definition's
// create button is not a feature: it follows the schema's createLink alone. Help is the element's own
// control, which only the host can hide.
/**
 * Shows or hides report controls according to the effective server suggestion and client overrides.
 *
 * @param {object} w - The loaded report controller whose schema features and saved reports drive visibility.
 * @returns {void} No value.
 *
 * Side effects: changes toolbar control visibility, rebuilds the create button, and refreshes saved-report selector options.
 */
export function applyFeatureChrome(w) {
    w.els.searchWrap.hidden = !featureEnabled(w, "search");
    let anyAlternateView = false;
    for (const btn of w.els.views.children) {
        if (btn.dataset.mode === "grid") continue;
        btn.hidden = !featureEnabled(w, btn.dataset.mode);
        anyAlternateView ||= !btn.hidden;
    }
    w.els.views.hidden = !anyAlternateView;
    w.els.helpBtn.hidden = !featureEnabled(w, "help");
    w.els.actionsBtn.hidden = actionsMenuItems(w).length === 0;
    applyCreateButton(w);
    refreshSavedSelect(w);
}
