import { parseReportJson, stringifyReportJson } from "../shared/report-json.js";
import { DefaultReportRequiredError, EphemeralSavedReportStore, SavedReportTitleConflictError } from "./saved-reports.js";
export { installFetchInterceptor } from "./fetch-interceptor.js";

export async function createDemoHost(sampleOrders) {
    const { dotnet } = await import("./_framework/dotnet.js");
    const runtime = await dotnet.create();
    const assembly = await runtime.getAssemblyExports(runtime.getConfig().mainAssemblyName);
    const host = assembly.InteractiveReport.BrowserDemo.DemoHost;
    host.Initialize(JSON.stringify(sampleOrders));
    return host;
}

function jsonResponse(data, status = 200) {
    return new Response(stringifyReportJson(data), {
        status,
        headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
        },
    });
}

function errorResponse(status, code, title, description, details = null, validation) {
    return jsonResponse({
        code,
        title,
        description,
        details,
        validation,
        traceId: `trace-${Date.now()}`,
    }, status);
}

/** Enforces the two definition features that gate HTTP operations before reading the request. */
function disabledFeature(definition, feature) {
    if (!definition.features || definition.features.includes(feature)) return null;
    return errorResponse(403, "IR-1100", "Feature disabled", "This feature is not enabled for the report.", `'${feature}' is not enabled for this report`);
}

function pathWithinPrefix(pathname, prefix) {
    if (pathname === prefix) return "";
    return pathname.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : null;
}

function csvResponse(name, content, truncated) {
    const filename = `${String(name).replace(/[\\/\r\n"]/g, "_")}.csv`;
    return new Response(content, {
        status: 200,
        headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${filename}"`,
            "Cache-Control": "no-store",
            "X-IR-Truncated": String(truncated),
        },
    });
}

function xlsxResponse(name, content, truncated) {
    const filename = `${String(name).replace(/[\\/\r\n"]/g, "_")}.xlsx`;
    return new Response(Uint8Array.from(atob(content), character => character.charCodeAt(0)), { headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store", "X-IR-Truncated": String(truncated),
    } });
}

function htmlResponse(name, content) {
    const filename = `${String(name).replace(/[\\/\r\n"]/g, "_")}.html`;
    return new Response(content, { headers: {
        "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store", "X-IR-Truncated": "false",
    } });
}

export class InteractiveReportServer {
    constructor(host) {
        this.host = host;
        this.apiPrefix = "/api/reports";
        this.downloadPrefix = "/api/download";
        this.definitions = new Map();
        this.savedReports = new EphemeralSavedReportStore();
    }

    registerReport(definition) {
        this.host.Register(stringifyReportJson(definition));
        this.definitions.set(definition.name.toLowerCase(), definition);
    }

    async execute(name, operation, body = {}) {
        const response = parseReportJson(await this.host.Execute(name, operation, stringifyReportJson(body)));
        if (response.error) throw Object.assign(new Error(response.error.details), response.error);
        return response.value;
    }

    /**
     * Loads and hydrates a stored document, falling back to a stored or synthetic default.
     * All candidates use the same query path as client submissions; nothing is persisted.
     *
     * @param {string} reportName
     * @param {number|null} [id=null] - Omit to load the family's default.
     * @param {number|null} [pageSize=null] - Optional first-load page size; does not alter stored documents.
     * @returns {Promise<{summary: object|null, result: object}|null>} Null for an unknown saved ID.
     */
    async loadDocument(reportName, id = null, pageSize = null) {
        if (pageSize !== null && (!Number.isSafeInteger(pageSize) || pageSize < 1)) throw new TypeError("pageSize must be a positive integer.");
        const initial = state => {
            const { range, ...document } = state;
            if (pageSize !== null) document.page = { index: 1, size: pageSize };
            return document;
        };
        const requested = id === null ? null : this.savedReports.load(reportName, id);
        if (id !== null && !requested) return null;
        const defaultId = this.savedReports.defaultReportIds.get(reportName.toLowerCase());
        const fallback = defaultId == null || defaultId === id
            ? null : this.savedReports.load(reportName, defaultId);
        for (const candidate of [requested, fallback]) {
            if (!candidate) continue;
            try {
                return {
                    summary: candidate.summary,
                    result: await this.execute(reportName, "query", initial(candidate.state)),
                };
            } catch (err) {
                if (err.name === "AbortError") throw err;
            }
        }
        return {
            summary: null,
            result: await this.execute(reportName, "query", initial((await this.execute(reportName, "schema")).defaultState)),
        };
    }

    /**
     * Handles an incoming Fetch Request or URL + options and returns a Web API Response.
     *
     * @param {Request|string} input - URL string or Request object
     * @param {object} [init={}] - Fetch init options (method, body, headers)
     * @returns {Promise<Response>}
     */
    async handleRequest(input, init = {}) {
        let urlStr = typeof input === "string" ? input : input.url;
        const method = (init.method || (typeof input === "object" && input.method) || "GET").toUpperCase();

        // Extract path relative to root or apiPrefix
        let pathname = urlStr;
        try {
            const parsed = new URL(urlStr, "https://local.ir");
            pathname = parsed.pathname;
        } catch {
            pathname = urlStr.split("?")[0];
        }

        // Normalize the JSON and file-download endpoint prefixes. Keep track of the
        // namespace so report JSON routes cannot accidentally appear below /api/download.
        const downloadPath = pathWithinPrefix(pathname, this.downloadPrefix);
        const apiPath = pathWithinPrefix(pathname, this.apiPrefix);
        const isDownloadRequest = downloadPath !== null;
        if (isDownloadRequest) pathname = downloadPath;
        else if (apiPath !== null) pathname = apiPath;
        if (!pathname.startsWith("/")) {
            pathname = "/" + pathname;
        }

        // Parse JSON body helper
        const readBody = async () => {
            if (init.body !== undefined && init.body !== null) {
                if (typeof init.body === "string") return parseReportJson(init.body);
                return init.body;
            }
            if (typeof input === "object" && typeof input.text === "function")
                return parseReportJson(await input.text() || "{}");
            return {};
        };

        try {
            // Every family-scoped route names a registered definition first. An unknown name is
            // the protocol's missing-or-hidden report, never a validation failure.
            const familyMatch = /^\/([^/?#]+)\/[^/?#]+/.exec(pathname);
            if (familyMatch) {
                const family = decodeURIComponent(familyMatch[1]);
                if (!/^\d+$/.test(family) && !this.definitions.has(family.toLowerCase()))
                    return errorResponse(404, "IR-1001", "Report not found", `Report '${family}' was not found.`);
            }

            // The production client posts to /api/download/{name}/{format}.
            if (isDownloadRequest) {
                const downloadMatch = /^\/([^/?#]+)\/([^/?#]+)\/?$/.exec(pathname);
                if (!downloadMatch || method !== "POST") {
                    return errorResponse(404, "IR-1003", "Endpoint not found", `No download endpoint matches '${pathname}' with method ${method}.`);
                }

                const name = decodeURIComponent(downloadMatch[1]);
                const format = decodeURIComponent(downloadMatch[2]).toLowerCase();
                if (!["csv", "xlsx", "html"].includes(format)) {
                    return errorResponse(400, "IR-1101", "Unsupported export format", `Export format '${format}' is not supported.`);
                }

                const disabled = disabledFeature(this.definitions.get(name.toLowerCase()), "download");
                if (disabled) return disabled;
                const state = await readBody();
                if (format === "html") return htmlResponse(name, await this.execute(name, "html", state));
                const exported = await this.execute(name, format, state);
                return (format === "xlsx" ? xlsxResponse : csvResponse)(name, exported.content, exported.truncated);
            }

            // 1. /whoami
            if (pathname === "/whoami" && method === "GET") {
                return jsonResponse({
                    authenticated: true,
                    identity: "demo-user",
                    isAdministrator: true,
                    administratorSource: "configuration",
                    administratorsManagedByApplication: false,
                    name: "Demo User",
                    authenticationType: "ephemeral",
                    claims: [],
                });
            }

            // 2. Listing registered report configurations: GET / or GET ""
            if ((pathname === "" || pathname === "/") && method === "GET") {
                const list = [];
                for (const def of this.definitions.values()) {
                    list.push({
                        name: def.name,
                        title: def.title || def.name,
                    });
                }
                return jsonResponse(list);
            }

            // Match /{name}/schema
            const schemaMatch = /^\/([^/?#]+)\/schema\/?$/.exec(pathname);
            if (schemaMatch && method === "GET") {
                const name = decodeURIComponent(schemaMatch[1]);
                const schema = await this.execute(name, "schema");
                return jsonResponse(schema);
            }

            // Match /{name}/query
            const queryMatch = /^\/([^/?#]+)\/query\/?$/.exec(pathname);
            if (queryMatch && method === "POST") {
                const name = decodeURIComponent(queryMatch[1]);
                const state = await readBody();
                const result = await this.execute(name, "query", state);
                return jsonResponse(result);
            }

            // Match /{name}/lov
            const lovMatch = /^\/([^/?#]+)\/lov\/?$/.exec(pathname);
            if (lovMatch && method === "POST") {
                const name = decodeURIComponent(lovMatch[1]);
                const req = await readBody();
                const result = await this.execute(name, "lov", req);
                return jsonResponse(result);
            }

            // Match /{name}/export or /{name}/csv (POST or GET)
            const exportMatch = /^\/([^/?#]+)\/(export|csv)\/?$/.exec(pathname);
            if (exportMatch && (method === "POST" || method === "GET")) {
                const name = decodeURIComponent(exportMatch[1]);
                const disabled = disabledFeature(this.definitions.get(name.toLowerCase()), "download");
                if (disabled) return disabled;
                const state = method === "POST" ? await readBody() : {};
                const exported = await this.execute(name, "csv", state);
                return csvResponse(name, exported.content, exported.truncated);
            }

            // Match saved reports:
            // POST /{name}/saved
            const saveMatch = /^\/([^/?#]+)\/saved\/?$/.exec(pathname);
            if (saveMatch && method === "POST") {
                const name = decodeURIComponent(saveMatch[1]);
                const definition = this.definitions.get(name.toLowerCase());
                if (!definition)
                    return errorResponse(404, "IR-1001", "Report not found", `Report '${name}' was not found.`);
                const disabled = disabledFeature(definition, "savedReports");
                if (disabled) return disabled;
                const req = await readBody();
                const now = new Date();
                const state = await this.execute(definition.name, "prepare", req.state);
                const summary = this.savedReports.save(definition.name, { ...req, state }, now);
                return jsonResponse(summary, 201);
            }

            // GET /{name}/{id} or /{name}/default (Load and hydrate a report document)
            const loadMatch = /^\/([^/?#]+)\/(\d+|default)\/?$/.exec(pathname);
            if (loadMatch && method === "GET") {
                const name = decodeURIComponent(loadMatch[1]);
                if (!this.definitions.has(name.toLowerCase()))
                    return errorResponse(404, "IR-1001", "Report not found", `Report '${name}' was not found.`);
                const id = loadMatch[2] === "default" ? null : Number(loadMatch[2]);
                const sizes = new URL(urlStr, "https://local.ir").searchParams.getAll("pageSize");
                if (id === null && sizes.length && (sizes.length !== 1 || !/^[1-9]\d*$/.test(sizes[0]) || Number(sizes[0]) > 2147483647))
                    return errorResponse(400, "IR-1201", "Report state failed validation", "pageSize must be a single positive integer.");
                const doc = await this.loadDocument(name, id, id === null && sizes.length ? Number(sizes[0]) : null);
                if (!doc) {
                    return errorResponse(404, "IR-1002", "Saved report not found", `Saved report #${id} was not found for report '${name}'.`);
                }
                return jsonResponse(doc);
            }

            // PUT /{id} (Update saved report)
            const updateMatch = /^\/(\d+)\/?$/.exec(pathname);
            if (updateMatch && method === "PUT") {
                const id = Number(updateMatch[1]);
                const req = await readBody();
                const now = new Date();
                const record = this.savedReports.reports.get(id);
                const update = record && req.state != null
                    ? { ...req, state: await this.execute(record.reportName, "prepare", req.state) }
                    : req;
                const updated = this.savedReports.update(id, update, now);
                if (!updated) {
                    return errorResponse(404, "IR-1002", "Saved report not found", `Saved report #${id} was not found.`);
                }
                return jsonResponse(updated);
            }

            // DELETE /{id} (Delete saved report)
            const deleteMatch = /^\/(\d+)\/?$/.exec(pathname);
            if (deleteMatch && method === "DELETE") {
                const id = Number(deleteMatch[1]);
                const deleted = this.savedReports.delete(id);
                if (!deleted) {
                    return errorResponse(404, "IR-1002", "Saved report not found", `Saved report #${id} was not found.`);
                }
                return new Response(null, { status: 204 });
            }

            // GET /{name} (List saved reports for a family)
            const listMatch = /^\/([^/?#]+)\/?$/.exec(pathname);
            if (listMatch && method === "GET") {
                const name = decodeURIComponent(listMatch[1]);
                // If name is a registered definition or recognized family:
                if (this.definitions.has(name.toLowerCase())) {
                    const list = this.savedReports.list(name);
                    return jsonResponse(list);
                }
            }

            return errorResponse(404, "IR-1003", "Endpoint not found", `No endpoint matches '${pathname}' with method ${method}.`);
        } catch (err) {
            // Error documents carry the protocol's codes and a sanitized description, as the C#
            // server's do; a stack trace belongs in the console, not in the report banner.
            if (err.code === "IR-1201")
                return errorResponse(400, "IR-1201", "Report state failed validation", "One or more report settings are invalid.", err.message, err.validation);
            if (err.code === "IR-1102")
                return errorResponse(422, "IR-1102", "Export limit exceeded", "Narrow the report filters and try again.", err.message);
            if (err instanceof SavedReportTitleConflictError)
                return errorResponse(409, "IR-1309", "Saved report title conflict", err.message);
            if (err instanceof DefaultReportRequiredError)
                return errorResponse(400, "IR-1312", "Default report required", err.message);
            return errorResponse(400, "IR-1201", "Report state failed validation", err.message || String(err));
        }
    }
}
