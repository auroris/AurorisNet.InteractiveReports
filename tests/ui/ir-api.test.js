import assert from "node:assert/strict";
import test from "node:test";
import { IntlMessageFormat } from "intl-messageformat";
import { cloneReportJson, equalParameterNumbers, parameterNumberText, parseParameterNumber, parseReportJson, stringifyReportJson } from "../../src/shared/report-json.js";
import { ApiError, api, apiUrl, download, dispositionFilename, downloadFile, errorLines, errorText, withQuery } from "../../src/client/core/api.js";
import { searchUsers } from "../../src/client/admin/users.js";
import { loadWhoami } from "../../src/client/core/identity.js";
import {
    localeCatalogs,
    localizedError,
    supportedErrorCodes,
    supportedLocales,
    supportedMessageKeys,
    translate,
} from "../../src/client/core/localization.js";

test("API URLs normalize the base and encode every path segment", () => {
    assert.equal(
        apiUrl("/api/reports/", "sales / west", "schema"),
        "/api/reports/sales%20%2F%20west/schema");
});

test("API paths precede base queries and fragments without changing relative or absolute bases", () => {
    assert.equal(apiUrl("/root/api/reports/?topic=Fuel%20planning&route=/", "sales / west", "schema"),
        "/root/api/reports/sales%20%2F%20west/schema?topic=Fuel%20planning&route=/");
    assert.equal(apiUrl("https://host.example/api/reports///?tag=one&tag=two#section", "orders", "query"),
        "https://host.example/api/reports/orders/query?tag=one&tag=two#section");
    assert.equal(apiUrl("../reports/?route=/", "orders"), "../reports/orders?route=/");
    assert.equal(apiUrl("/reports///?route=/"), "/reports?route=/");
    assert.equal(apiUrl("/reports/#part", "orders"), "/reports/orders#part");
});

test("request query values merge with base parameters and replace their own prior value", () => {
    assert.equal(withQuery("../reports/orders/default?topic=Fuel&tag=one&tag=two&pageSize=20#part", { pageSize: 8 }),
        "../reports/orders/default?topic=Fuel&tag=one&tag=two&pageSize=8#part");
    assert.equal(withQuery("https://host.example/reports?topic=Fuel#part", { search: "North & East" }),
        "https://host.example/reports?topic=Fuel&search=North+%26+East#part");
    assert.equal(withQuery("/reports?search=old&topic=Fuel", { search: null }), "/reports?topic=Fuel");
});

test("request query values survive in a browser whose URLSearchParams has no size", t => {
    // The size property reached browsers in 2023; the element supports older ones elsewhere (no Popover API, no
    // JSON.rawJSON), and there a dropped query loses the host's base parameters and the first page size.
    const Native = globalThis.URLSearchParams;
    globalThis.URLSearchParams = class extends Native { get size() { return undefined; } };
    t.after(() => { globalThis.URLSearchParams = Native; });
    assert.equal(withQuery("../reports/orders/default?tenant=west#part", { pageSize: 8 }),
        "../reports/orders/default?tenant=west&pageSize=8#part");
    assert.equal(withQuery("/reports/admin/users", { search: "North & East" }), "/reports/admin/users?search=North+%26+East");
    assert.equal(withQuery("/reports?search=old", { search: null }), "/reports");
});

test("admin user search retains base query parameters", async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async url => { calls.push(url); return new Response('{"items":[]}'); };
    try {
        await searchUsers("/reports/?tenant=west&search=old", "North & East");
        assert.equal(calls[0], "/reports/admin/users?tenant=west&search=North+%26+East");
        await searchUsers("/reports/?tenant=west&search=old", "");
        assert.equal(calls[1], "/reports/admin/users?tenant=west");
    } finally { globalThis.fetch = originalFetch; }
});

test("coded errors localize their core message and retain untranslated details", () => {
    const err = new ApiError({
        code: "IR-1201",
        title: "Server title is only a fallback",
        description: "Server description is only a fallback.",
        details: "tables.base.composables[0]: Unknown column X\ntables.base.composables[0]: Bad expression",
        traceId: "00-abc-01",
    }, 400);
    // The correlation reference is appended by each presenter in its own format.
    assert.equal(err.code, "IR-1201");
    assert.deepEqual(errorLines(err, "en"), [
        "Report state failed validation",
        "One or more report settings are invalid.",
        "tables.base.composables[0]: Unknown column X",
        "tables.base.composables[0]: Bad expression",
    ]);
    assert.deepEqual(errorLines(err, "fr-CA"), [
        "Échec de la validation de l’état du rapport",
        "Un ou plusieurs paramètres du rapport ne sont pas valides.",
        "tables.base.composables[0]: Unknown column X",
        "tables.base.composables[0]: Bad expression",
    ]);
    assert.deepEqual(errorLines(new ApiError({}, 502)), ["HTTP 502"]);
    assert.deepEqual(errorLines(new Error("plain failure")), ["plain failure"]);
    assert.deepEqual(errorLines("just text"), ["just text"]);
    assert.equal(errorText(err, null, "en"),
        "Report state failed validation — One or more report settings are invalid. — tables.base.composables[0]: Unknown column X — tables.base.composables[0]: Bad expression (ref 00-abc-01)");
    assert.equal(errorText(err, null, "fr-CA"),
        "Échec de la validation de l’état du rapport — Un ou plusieurs paramètres du rapport ne sont pas valides. — tables.base.composables[0]: Unknown column X — tables.base.composables[0]: Bad expression (réf. 00-abc-01)");

    const future = new ApiError({
        code: "IR-9999",
        title: "Future server title",
        description: "Future server description.",
    }, 400);
    assert.deepEqual(
        errorLines(future, "fr-CA"),
        ["Future server title", "Future server description."],
        "unknown codes fall back to the server while catalogs are out of step");
});

test("every client error code has English and Canadian French copy", () => {
    assert.deepEqual(supportedLocales, ["en", "fr-CA"]);
    assert.equal(new Set(supportedErrorCodes).size, supportedErrorCodes.length);
    for (const code of supportedErrorCodes) {
        assert.match(code, /^IR-\d{4}$/);
        for (const locale of supportedLocales) {
            const message = localizedError(code, locale);
            assert.ok(message?.title, `${code} has a ${locale} title`);
            assert.ok(message?.description, `${code} has a ${locale} description`);
        }
    }
});

test("the full UI catalogs have matching, valid ICU messages", () => {
    assert.equal(new Set(supportedMessageKeys).size, supportedMessageKeys.length);
    for (const locale of supportedLocales) {
        const keys = Object.keys(localeCatalogs[locale].messages);
        assert.deepEqual(keys, supportedMessageKeys, `${locale} follows the canonical key order`);
        for (const key of keys) {
            const message = localeCatalogs[locale].messages[key];
            assert.ok(message, `${key} has ${locale} copy`);
            assert.doesNotThrow(
                () => new IntlMessageFormat(message, locale),
                `${key} has valid ${locale} ICU syntax`);
        }
    }

    assert.equal(
        translate("fr-CA", "chart.description", {
            type: "bar",
            summary: "revenus par région",
            count: 2,
        }),
        "Graphique à barres de revenus par région. 2 points de données.");
});

test("whoami shares the optional-endpoint policy and coalesces concurrent requests", async () => {
    const originalFetch = globalThis.fetch;
    let status = 200;
    let body = { identity: "test-user" };
    let calls = 0;
    globalThis.fetch = async () => {
        calls++;
        await new Promise(resolve => setTimeout(resolve, 0));
        return new Response(body === null ? null : JSON.stringify(body), {
            status,
            headers: { "Content-Type": "application/json" },
        });
    };

    try {
        const [first, second] = await Promise.all([
            loadWhoami("/api/reports"),
            loadWhoami("/api/reports"),
        ]);
        assert.equal(calls, 1, "the admin shell and embedded report share one in-flight request");
        assert.deepEqual(first, second);
        assert.equal(first.whoami.identity, "test-user");
        assert.equal(first.error, null);

        status = 404;
        body = null;
        const absent = await loadWhoami("/api/reports");
        assert.equal(absent.whoami, null);
        assert.equal(absent.error, null);

        status = 500;
        body = {
            code: "IR-1202",
            description: "Identity lookup failed.",
            title: "Identity failed",
            traceId: "trace-1",
        };
        const failed = await loadWhoami("/api/reports");
        assert.equal(failed.whoami, null);
        assert.equal(failed.error.status, 500);
        assert.equal(failed.error.traceId, "trace-1");
    } finally {
        globalThis.fetch = originalFetch;
    }
});

test("a download's name prefers the UTF-8 form of Content-Disposition", () => {
    assert.equal(dispositionFilename("attachment; filename=_tapes.csv; filename*=UTF-8''%C3%89tapes-2026-10-01-2026-10-31.csv"),
        "Étapes-2026-10-01-2026-10-31.csv");
    assert.equal(dispositionFilename('attachment; filename="orders.test.json"'), "orders.test.json");
    assert.equal(dispositionFilename("attachment; filename=Cases.csv; filename*=UTF-8''Cases.csv"), "Cases.csv");
    assert.equal(dispositionFilename("attachment; filename=plain.csv; filename*=UTF-8''%E0%A4%A"), "plain.csv");
    assert.equal(dispositionFilename(""), null);
});

test("file downloads preserve GET for admin JSON and POST for report exports", async () => {
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = async (url, options) => {
        calls.push({ url, options });
        return new Response("document", {
            headers: {
                "Content-Disposition": 'attachment; filename="orders.test.json"',
                "X-IR-Truncated": "true",
            },
        });
    };

    try {
        const file = await downloadFile("/api/reports/admin/saved/1/document");
        assert.equal(calls[0].options.method, "GET");
        assert.equal(calls[0].options.body, undefined);
        assert.equal(file.filename, "orders.test.json");
        assert.equal(await file.blob.text(), "document");

        const exported = await download("/api/reports/42/export", { search: "open" });
        assert.equal(calls[1].options.method, "POST");
        assert.equal(calls[1].options.body, '{"search":"open"}');
        assert.equal(exported.truncated, true);
    } finally {
        globalThis.fetch = originalFetch;
    }
});

// Node 24 and current browsers keep an exact decimal with JSON.rawJSON and the reviver's source text. Older runtimes
// have neither, and there every server response goes through the two-pass fallback, so each codec test runs both ways.
const codecRuntimes = [
    ["with JSON.rawJSON", () => {}],
    ["without JSON.rawJSON", t => {
        const native = Object.getOwnPropertyDescriptor(JSON, "rawJSON");
        if (!native) return;
        Object.defineProperty(JSON, "rawJSON", { ...native, value: undefined });
        t.after(() => Object.defineProperty(JSON, "rawJSON", native));
    }],
];

for (const [runtime, prepare] of codecRuntimes) {
    test(`number inputs, schema defaults, report queries and downloads preserve exact JSON decimals ${runtime}`, async t => {
        prepare(t);
        const max = "79228162514264337593543950335";
        const fraction = "0.10000000000000001";
        const schema = '{"parameters":[{"name":"amount","type":"number","default":' + max + '}]}';
        const echo = '{"document":{"parameters":{"amount":' + fraction + '}},"rows":[{"type":"number","default":' + max + ',"amount":' + fraction + '}]}';
        const calls = [];
        t.mock.method(globalThis, "fetch", async (url, options) => {
            calls.push(options.body);
            return new Response(url === "/schema" ? schema : url === "/query" ? echo : "csv");
        });

        const payload = await api("/schema");
        assert.equal(parameterNumberText(payload.parameters[0].default), max);
        assert.deepEqual(JSON.parse(stringifyReportJson(payload, 2)), JSON.parse(schema));
        assert.ok(stringifyReportJson(payload, 2).includes('"default": ' + max));

        const input = parseParameterNumber(fraction);
        const result = await api("/query", { method: "POST", body: { parameters: { amount: input } } });
        assert.equal(calls[1], '{"parameters":{"amount":' + fraction + '}}');
        assert.equal(parameterNumberText(result.document.parameters.amount), fraction);
        assert.deepEqual(result.rows, [{ type: "number", default: Number(max), amount: 0.1 }]);
        const detail = cloneReportJson({ parameters: result.document.parameters, asOf: "2026-01-01T00:00:00Z" });
        assert.notEqual(detail.parameters, result.document.parameters);
        assert.equal(parameterNumberText(cloneReportJson(detail.parameters).amount), fraction);
        assert.equal(parameterNumberText(cloneReportJson(input)), fraction);
        const file = await download("/download", detail);
        assert.equal(await file.blob.text(), "csv");
        assert.equal(calls[2], '{"parameters":{"amount":' + fraction + '},"asOf":"2026-01-01T00:00:00Z"}');
    });

    test(`a string that begins with NUL survives a round trip beside an exact number ${runtime}`, t => {
        prepare(t);
        const fraction = "0.10000000000000001";
        const wire = stringifyReportJson({ note: "\u0000x", plain: "\u0000", parameters: { n: parseParameterNumber(fraction) } });
        assert.equal(wire, '{"note":"\\u0000x","plain":"\\u0000","parameters":{"n":' + fraction + "}}");
        const read = parseReportJson(wire);
        assert.equal(read.note, "\u0000x");
        assert.equal(read.plain, "\u0000");
        assert.equal(parameterNumberText(read.parameters.n), fraction);
        assert.equal(stringifyReportJson(read), wire, "a second trip changes nothing");
    });

    test(`a long number outside parameters stays an ordinary number, and one in a key is left alone ${runtime}`, t => {
        prepare(t);
        const long = "12345678901234567890";
        const read = parseReportJson('{"rows":[{"' + long + '":1,"big":' + long + ',"text":"' + long + '"}],"parameters":{"n":' + long + "}}");
        assert.deepEqual(read.rows, [{ [long]: 1, big: Number(long), text: long }]);
        assert.equal(typeof read.rows[0].big, "number");
        assert.equal(parameterNumberText(read.parameters.n), long);
        assert.equal(stringifyReportJson(read.parameters), '{"n":' + long + "}");
    });
}

test("equivalent decimal spellings compare equally without conflating nearby inputs or numeric-looking text", () => {
    for (const value of ["3", "3.0", "3e0", "003.00"]) assert.equal(parseParameterNumber(value), 3);
    assert.equal(parseParameterNumber(".25"), 0.25);
    assert.equal(parseParameterNumber(" "), null);
    assert.ok(Number.isNaN(parseParameterNumber("12abc")));
    assert.equal(parameterNumberText("3"), "");
    assert.equal(parameterNumberText(null), "");
    assert.equal(parameterNumberText(parseParameterNumber("009007199254740993")), "9007199254740993");
    const exact = parseParameterNumber("0.10000000000000001");
    assert.ok(equalParameterNumbers(exact, parseParameterNumber("1.00000000000000010e-1")));
    assert.ok(!equalParameterNumbers(exact, 0.1));
    assert.ok(!equalParameterNumbers("3", 3));
});
