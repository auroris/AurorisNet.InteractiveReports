// Pagination renderer for first/previous/next/last controls, the visible row range, and elapsed time. Page
// size lives in Actions → Pagination so the report document has one authoritative control. Page moves go
// through w.apply like every other state change; a page move is the one mutation that must not
// reset the page index back to 1.

import { Fragment, h } from "preact";
import { mount } from "../../core/preact-mount.js";
import { pager as styles } from "../../.generated/styles.js";
import { translate } from "../../core/localization.js";
import { featureEnabled } from "../schema.js";
import { modeOf } from "../state.js";
import { formatInteger, parseReportNumber } from "./format.js";

/**
 * Updates the requested page and runs the resulting report query.
 *
 * @param {object} w - The report controller whose state and active query will be updated.
 * @param {number} index - The one-based page index to request.
 * @returns {Promise<void>} The controller's apply operation, which settles after the page query completes.
 *
 * Side effects: updates `doc.page.index` without resetting it and runs the report.
 */
const gotoPage = (w, index) => w.applyOrBanner(d => { d.page.index = index; }, { resetPage: false });

/**
 * Updates the pager tree with localized navigation, range, total, and elapsed time.
 *
 * @param {object} w - The report controller providing the last result, state, and localized actions.
 * @param {Element} container - The pager region to replace.
 * @returns {void} No value.
 *
 * Side effects: mounts or updates the controls in the existing pager region.
 */
export function renderPager(w, container) {
    mount(w, container, h(Pager, { w }));
}

/** Renders the current result range and its supported page moves. */
function Pager({ w }) {
    const result = w.lastResult;
    if (!result) return null;

    const { index, size } = result.page;
    const all = size === 0;
    const total = result.totalRows;
    const totalCount = parseReportNumber(total) ?? parseReportNumber(0);
    const zero = totalCount.eq(0);
    const mode = modeOf(w.doc);
    const unit = mode === "groupBy" ? "Groups" : mode === "chart" ? "Points" : "Rows";
    const start = zero ? totalCount : all ? parseReportNumber(1) : parseReportNumber(index - 1).times(size).plus(1);
    const end = zero ? totalCount : start.plus(result.rows.length).minus(1);
    const hasNext = !all && parseReportNumber(index).times(size).lt(totalCount);
    // Round the arbitrary-precision count before converting the protocol's page index back to a
    // JavaScript number. This avoids deriving the last page from a lossy totalRows conversion.
    const lastIndex = all || zero ? 1 : Number(totalCount.div(size).round(0, 3).toFixed(0));
    const paginationEnabled = featureEnabled(w, "pagination");

    return h(Fragment, null,
        h("div", { class: styles.controls },
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || index <= 1,
                "aria-label": translate(w, "pagination.first"), onClick: () => gotoPage(w, 1),
            }, "«"),
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || index <= 1,
                "aria-label": translate(w, "pagination.previous"), onClick: () => gotoPage(w, index - 1),
            }, "‹"),
            h("span", { class: styles.range },
                zero
                    ? translate(w, `pagination.zero${unit}`, { count: 0 })
                    : translate(w, `pagination.range${unit}`, {
                        start: formatInteger(start.toString(), w),
                        end: formatInteger(end.toString(), w),
                        total: formatInteger(totalCount.toString(), w),
                    })),
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || !hasNext,
                "aria-label": translate(w, "pagination.next"), onClick: () => gotoPage(w, index + 1),
            }, "›"),
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || !hasNext,
                "aria-label": translate(w, "pagination.last"), onClick: () => gotoPage(w, lastIndex),
            }, "»")),
        h("div", null, translate(w, "pagination.elapsed", { milliseconds: result.elapsedMs })));
}
