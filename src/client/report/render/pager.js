// Pagination renderer for first/previous/next/last controls, the visible row range, and elapsed time. Page
// size lives in Actions → Pagination so the report document has one authoritative control. Page moves go
// through w.apply like every other state change; a page move is the one mutation that must not
// reset the page index back to 1.

import { Fragment, h } from "preact";
import { recoverFocus } from "../../core/focus.js";
import { mount } from "../../core/preact-mount.js";
import { pager as styles } from "../../.generated/styles.js";
import { translate } from "../../core/localization.js";
import { emptyMessage } from "../embedding.js";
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

/** Returns the total of a result as an exact number. */
const totalOf = result => parseReportNumber(result.totalRows) ?? parseReportNumber(0);

/**
 * Formats which rows, groups or points of the whole result the current page shows.
 *
 * @param {object} w - The report controller providing the last result, the view mode, and localization.
 * @returns {string} The range text, such as `1 – 50 of 500 rows`.
 */
function rangeText(w) {
    const result = w.lastResult;
    const { index, size } = result.page;
    const total = totalOf(result);
    const mode = modeOf(w.doc);
    const unit = mode === "groupBy" ? "Groups" : mode === "chart" ? "Points" : "Rows";
    if (total.eq(0)) return translate(w, `pagination.zero${unit}`, { count: 0 });
    const start = size === 0 ? parseReportNumber(1) : parseReportNumber(index - 1).times(size).plus(1);
    const end = start.plus(result.rows.length).minus(1);
    return translate(w, `pagination.range${unit}`, {
        start: formatInteger(start.toString(), w),
        end: formatInteger(end.toString(), w),
        total: formatInteger(total.toString(), w),
        // Only chooses between singular and plural, so the loss of digits in a huge total does not show.
        count: Number(total.toString()),
    });
}

/**
 * Tells assistive technology what the accepted result holds. Nothing else on the page is a live
 * region for a search, filter, sort or page change, so a screen reader would say nothing.
 *
 * @param {object} w - The report controller providing the last result and the persistent status region.
 * @returns {void} No value.
 *
 * Side effects: replaces the text of the visually hidden status region.
 */
export function announceResult(w) {
    const { lastResult: result, els: { resultStatus } } = w;
    const text = totalOf(result).eq(0) ? emptyMessage(w)
        : modeOf(w.doc) === "calendar" ? translate(w, "calendar.entries", { count: result.rows.length })
            : rangeText(w);
    // A live region speaks only when its text changes, and two searches can each leave one row. The
    // no-break space makes the second text a new one without changing what is read.
    resultStatus.textContent = resultStatus.textContent === text ? `${text}\u00a0` : text;
}

/** Renders the current result range and its supported page moves. */
function Pager({ w }) {
    const result = w.lastResult;
    if (!result) return null;

    const { index, size } = result.page;
    const all = size === 0;
    const totalCount = totalOf(result);
    const zero = totalCount.eq(0);
    const hasNext = !all && parseReportNumber(index).times(size).lt(totalCount);
    // Round the arbitrary-precision count before converting the protocol's page index back to a
    // JavaScript number. This avoids deriving the last page from a lossy totalRows conversion.
    const lastIndex = all || zero ? 1 : Number(totalCount.div(size).round(0, 3).toFixed(0));
    const paginationEnabled = featureEnabled(w, "pagination");
    // At either end the pressed button disables itself. The keyboard then goes on from the button that leads back.
    const move = index => event => {
        const button = event.currentTarget;
        const group = button.parentElement;
        gotoPage(w, index).then(() => {
            if (button.disabled) recoverFocus(group.getRootNode(), ...group.querySelectorAll("[data-step]"));
        });
    };

    return h(Fragment, null,
        h("div", { class: styles.controls },
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || index <= 1,
                "aria-label": translate(w, "pagination.first"), onClick: move(1),
            }, "«"),
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || index <= 1,
                "data-step": "", "aria-label": translate(w, "pagination.previous"), onClick: move(index - 1),
            }, "‹"),
            h("span", { class: styles.range }, rangeText(w)),
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || !hasNext,
                "data-step": "", "aria-label": translate(w, "pagination.next"), onClick: move(index + 1),
            }, "›"),
            h("button", {
                type: "button", class: "ir-btn " + styles.button, disabled: !paginationEnabled || !hasNext,
                "aria-label": translate(w, "pagination.last"), onClick: move(lastIndex),
            }, "»")),
        h("div", null, translate(w, "pagination.elapsed", { milliseconds: result.elapsedMs })));
}
