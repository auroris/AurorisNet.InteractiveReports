// Export transport retrieves the current report artifact as data. The public custom-element
// method hands the result to its host; the Actions-menu command is a browser-download wrapper
// over the same request.

import { apiUrl, download, saveBlob, withQuery } from "../core/api.js";
import { h } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { downloadButton as styles } from "../.generated/styles.js";

/** A download-only follower also needs its source's first accepted parameter snapshot. */
function canExport(w) {
    return w.definitionName && w.schema && w.doc
        && (w.lastResult || w.downloadOnly && (w.parameterSource == null || w._sharedParameters));
}

/** Requests a CSV from the current document and saves it only when it contains the full result. */
export function DownloadButton({ w }) {
    const pending = useRef(null);
    const [state, setState] = useState("ready");
    useLayoutEffect(() => () => pending.current?.abort(), []);
    const start = async () => {
        if (pending.current || !canExport(w)) return;
        const controller = new AbortController();
        pending.current = controller;
        setState("exporting");
        w.clearError();
        try {
            const { blob, filename, truncated } = await w.getExport("csv", { signal: controller.signal });
            if (controller.signal.aborted) return;
            if (!truncated) saveBlob(blob, filename);
            setState(truncated ? "truncated" : "ready");
        } catch (error) {
            if (controller.signal.aborted) return;
            setState("ready");
            w.showError(error);
        } finally {
            pending.current = null;
        }
    };
    const label = w.getAttribute("report-title")?.trim() || w.schema?.title || w.definitionName || w.t("menu.download");
    return h("div", { class: styles.surface },
        h("button", { type: "button", class: "ir-btn", disabled: !canExport(w) || state === "exporting", onClick: start }, label),
        h("div", { role: "status", class: styles.status }, state === "truncated" ? w.t("parameters.fileTruncated") : ""));
}

/**
 * Asks for a file in the language of the grid. A host that already names a culture on its own address,
 * which it may read itself, keeps it.
 *
 * @param {object} w - The report controller providing the resolved locale.
 * @param {string} url - The export endpoint.
 * @returns {string} The endpoint with an `appCulture` parameter.
 */
function withCulture(w, url) {
    const query = /\?([^#]*)/.exec(url)?.[1] ?? "";
    const named = [...new URLSearchParams(query).keys()].some(name => name.toLowerCase() === "appculture");
    return named ? url : withQuery(url, { appCulture: w.locale });
}

/**
 * Creates the error used when an operation requires a valid report state.
 *
 * @param {string} message - The reason the export cannot start.
 * @returns {Error} An error named `InvalidStateError` for the public element API.
 */
function invalidState(message) {
    const error = new Error(message);
    error.name = "InvalidStateError";
    return error;
}

/**
 * Retrieves one server-generated representation of the current report without initiating a browser download.
 *
 * @param {object} w - The loaded report controller, which supplies the active state and report URL.
 * @param {string} [format="csv"] - The server export format, normalized to trimmed lowercase.
 * @param {{signal?: AbortSignal}} [options={}] - Optional cancellation for the export request.
 * @returns {Promise<{blob: Blob, filename: string, contentType: string, truncated: boolean}>} The file data and response metadata.
 * @throws {TypeError} When `format` is empty.
 * @throws {Error} When the report has not finished loading or the server request fails.
 *
 * Side effects: posts the serialized report state to the export endpoint.
 */
export async function retrieveExport(w, format = "csv", { signal } = {}) {
    format = String(format ?? "").trim().toLowerCase();
    if (!format) throw new TypeError("Export format must not be empty.");
    if (w.downloadOnly && format !== "csv") throw new TypeError("Download-only reports export CSV.");
    if (!canExport(w))
        throw invalidState("The report must finish loading before it can be exported.");

    const { blob, filename, truncated, response } = await download(
        withCulture(w, apiUrl(w.downloadBase, w.definitionName, format)),
        w.serialize(),
        { signal });
    return {
        blob,
        filename: filename ?? `${w.definitionName}.${format}`,
        contentType: response.headers.get("Content-Type") || blob.type || "application/octet-stream",
        truncated,
    };
}

/**
 * Requests the selected report export and hands the returned file to the browser.
 *
 * @param {object} w - The report controller that supplies export state, download services, and notifications.
 * @param {string} [format="csv"] - The server export format.
 * @returns {Promise<void>} Resolves after the download starts or the failure has been shown.
 *
 * Side effects: performs a network request, initiates a browser download, and may show a warning or error.
 */
export async function downloadExport(w, format = "csv") {
    try {
        const { blob, filename, truncated } = await retrieveExport(w, format);
        saveBlob(blob, filename);
        if (truncated) w.notify(w.t("report.exportTruncated"), "warn");
    } catch (err) {
        w.showError(err);
    }
}
