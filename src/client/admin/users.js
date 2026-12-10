// Administration account picker shared by the owner-reassignment, administrator-list, and
// report-access dialogs. It is a bounded, server-backed list of values over
// GET …/admin/users?search=: the application's user directory merged with the identities the
// server already knows. The search box doubles as free-form identity entry, so an account the
// directory does not list can still be named exactly.

import { api, apiUrl, withQuery } from "../core/api.js";
import { createRef, h } from "preact";
import { useLayoutEffect, useState } from "preact/hooks";

const USER_SEARCH_DEBOUNCE_MS = 200;

/**
 * Looks up account choices for administration controls.
 *
 * @param {string} base - The API base.
 * @param {string} [search=""] - Optional case-insensitive partial-match text.
 * @param {{signal?: AbortSignal}} [options={}] - Optional request cancellation.
 * @returns {Promise<{items: Array<{display: string, value: string}>, truncated: boolean}>} Bounded matches in server order.
 * @throws {ApiError} When the lookup fails.
 *
 * Side effects: performs a fetch.
 */
export async function searchUsers(base, search = "", { signal } = {}) {
    const text = String(search ?? "").trim();
    const url = withQuery(apiUrl(base, "admin", "users"), { search: text || null });
    const result = await api(url, { signal });
    return { items: result.items ?? [], truncated: result.truncated === true };
}

/**
 * Builds a searchable account picker. `input` is the search box and free-form identity field;
 * `results` holds the status line and the bounded result list. They are separate Preact nodes so the
 * input can sit inside a label or an add row while the results render beneath it.
 *
 * @param {object} w - The widget providing `base` and `t()`.
 * @param {{onPick: (user: {display: string, value: string}) => void, onError?: (error: Error) => void, onResults?: (items: Array<{display: string, value: string}>) => void, placeholder?: string}} options - Selection, failure, and result callbacks.
 * @returns {{input: import("preact").VNode, results: import("preact").VNode, value: string, load: () => Promise<void>, dispose: () => void}} The picker controller; `value` is the trimmed input text.
 *
 * Side effects: starts the initial lookup and debounces one lookup per keystroke burst.
 */
export function userPicker(w, { onPick, onError, onResults, placeholder } = {}) {
    const field = createRef();
    let timer;
    let request;
    let sequence = 0;
    let setResults;

    /** Loads the current search and ignores replies superseded by another lookup or disposal. */
    async function load() {
        const current = ++sequence;
        request?.abort();
        request = new AbortController();
        setResults({ items: [], status: w.t("users.loading") });
        try {
            const { items, truncated } = await searchUsers(w.base, field.current.value, { signal: request.signal });
            if (current !== sequence) return;
            const status = !items.length ? w.t("users.empty")
                : truncated ? w.t("users.truncated", { count: items.length }) : "";
            setResults({ items, status });
            onResults?.(items);
        } catch (error) {
            if (error?.name === "AbortError" || current !== sequence) return;
            setResults({ items: [], status: "" });
            onError?.(error);
        }
    }

    /** Cancels a pending debounce and invalidates the in-flight reply when its dialog closes. */
    function dispose() {
        ++sequence;
        clearTimeout(timer);
        request?.abort();
    }

    /** Displays the live status and keyboard-accessible directory choices for this picker. */
    function Results() {
        const [result, update] = useState({ items: [], status: w.t("users.loading") });
        useLayoutEffect(() => {
            setResults = update;
            void load();
            return dispose;
        }, []);
        return h("div", { class: "ir-users-results" },
            h("p", { class: "ir-dialog-note ir-users-status", "aria-live": "polite" }, result.status),
            h("div", { class: "ir-users-items", role: "listbox", "aria-label": w.t("users.results") },
                result.items.map(user => h("button", {
                    key: user.value, type: "button", class: "ir-users-item", role: "option",
                    onClick: () => onPick?.(user),
                },
                h("span", { class: "ir-users-display" }, user.display ?? user.value),
                user.display && user.display !== user.value
                    ? h("span", { class: "ir-users-value" }, user.value)
                    : null))));
    }

    return {
        input: h("input", {
            ref: field, class: "ir-input ir-input-wide", type: "text", autocomplete: "off",
            spellcheck: false, maxLength: 200, placeholder: placeholder ?? w.t("users.searchPlaceholder"),
            onInput: () => {
                clearTimeout(timer);
                timer = setTimeout(() => void load(), USER_SEARCH_DEBOUNCE_MS);
            },
        }),
        results: h(Results),
        get value() { return field.current.value.trim(); },
        set value(text) { field.current.value = text ?? ""; },
        load,
        dispose,
    };
}
