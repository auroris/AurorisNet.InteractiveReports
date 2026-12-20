import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { settle } from "./report-state-fixture.js";

const window = new Window({ url: "https://host.example/admin" });
Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot,
    customElements: window.customElements,
    Node: window.Node,
    Event: window.Event,
    Option: function Option(text = "", value = "") {
        const option = window.document.createElement("option");
        option.textContent = text;
        option.value = value;
        return option;
    },
    CustomEvent: window.CustomEvent,
    requestAnimationFrame: callback => setTimeout(callback, 0),
});

// Per-test whoami behavior; the embedded __saved-reports listing 404s throughout
// (the non-administrator experience).
let whoami = null;
let whoamiStatus = 404;
let whoamiCalls = 0;
let users = null; // Directory entries, or null when the lookup route does not exist.
let userSearches = [];
let administrators = null; // { configured, database, managedByApplication }, or null for a 404.
let administratorCalls = [];
let savedCalls = [];
let documentCalls = [];
let deleteCalls = [];
const storedDocument = { version: 1, title: "Broken", state: { activeTable: "missing", tables: {} } };
const json = (value, status = 200) => new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
});
globalThis.fetch = async (url, options = {}) => {
    const method = options.method ?? "GET";
    const target = new URL(String(url), "https://host.example");
    const path = target.pathname;
    const body = options.body === undefined ? null : JSON.parse(options.body);
    if (path === "/admin-api") {
        return json([{ name: "orders", title: "Orders" }]);
    }
    if (path === "/admin-api/orders") {
        return json([]);
    }
    if (path === "/admin-api/admin/saved/42/document") {
        documentCalls.push({ path, method });
        return json(storedDocument);
    }
    if (path === "/admin-api/admin/saved/43/document") {
        documentCalls.push({ path, method });
        return new Response(JSON.stringify(storedDocument), { headers: {
            "Content-Type": "application/json",
            "Content-Disposition": "attachment; filename=R_gional.report.json; filename*=UTF-8''R%C3%A9gional.report.json",
        } });
    }
    if (path === "/admin-api/admin/orders/documents" && method === "POST") {
        documentCalls.push({ path, method, body });
        return json({ id: 43, title: body.title });
    }
    if (path.endsWith("/whoami")) {
        whoamiCalls++;
        return whoami === null
            ? new Response(null, { status: whoamiStatus })
            : json(whoami, whoamiStatus);
    }
    if (path.endsWith("/admin/users")) {
        const search = (target.searchParams.get("search") ?? "").toLocaleLowerCase();
        userSearches.push(search);
        if (users === null) return new Response(null, { status: 404 });
        return json({
            items: users.filter(user => !search
                || user.display.toLocaleLowerCase().includes(search)
                || user.value.toLocaleLowerCase().includes(search)),
            truncated: false,
        });
    }
    if (path.endsWith("/admin/administrators")) {
        administratorCalls.push({ method, body });
        if (method === "GET") {
            return administrators === null
                ? new Response(null, { status: 404 })
                : json(administrators);
        }
        return new Response(null, { status: 204 });
    }
    if (path === "/admin-api/21" && method === "PUT") {
        savedCalls.push(body);
        return json({ id: 21, title: "Regional" });
    }
    if (path === "/admin-api/21" && method === "DELETE") {
        deleteCalls.push(path);
        return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
};

await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir-admin.js");

const asAdministrator = (identity = "admin-user", source = "configuration") => {
    whoami = {
        authenticated: true,
        identity,
        isAdministrator: true,
        administratorSource: source,
        administratorsManagedByApplication: source === "application" || source === "policy",
    };
    whoamiStatus = 200;
};

const directory = [
    { display: "Ada Lovelace", value: "ada-id" },
    { display: "Grace Hopper", value: "grace-id" },
];

const submit = form => form.dispatchEvent(new Event("submit"));

async function mount(language = null) {
    whoamiCalls = 0;
    userSearches = [];
    administratorCalls = [];
    savedCalls = [];
    documentCalls = [];
    deleteCalls = [];
    const admin = document.createElement("interactive-report-admin");
    admin.setAttribute("api-base", "/admin-api");
    if (language) admin.setAttribute("lang", language);
    document.body.append(admin);
    await settle(() => admin.shadowRoot?.querySelector(".ir-admin-bar") && whoamiCalls > 0
        && administratorCalls.length > 0);
    return admin;
}

const toolbarButtons = admin => [...admin.shadowRoot.querySelectorAll(".ir-admin-bar button")]
    .filter(button => !button.hidden)
    .map(button => button.textContent.trim());

test("the administration shell and its embedded report share the selected locale", async () => {
    asAdministrator("administrateur");
    administrators = { configured: ["administrateur"], database: [], managedByApplication: false };
    const admin = await mount("fr-CA");

    assert.deepEqual(toolbarButtons(admin), ["Actualiser", "Téléverser un JSON…", "Administrateurs…"]);
    assert.equal(admin.shadowRoot.querySelector(".ir-admin-count").textContent,
        "Connecté en tant que administrateur");
    assert.equal(admin.shadowRoot.querySelector("interactive-report").getAttribute("lang"), "fr-CA");
    assert.deepEqual(admin.availableReports.map(report => [report.name, report.title]), [
        ["orders", "Orders"],
    ], "import destinations come from configured families independently of saved documents");

    admin.remove();
    administrators = null;
});

test("the admin state viewer reads the stored document without ordinary-load fallback", async () => {
    asAdministrator();
    const admin = await mount();
    await admin.viewState(42, { TITLE: "Broken", REPORT_NAME: "orders" });
    assert.deepEqual(JSON.parse(admin.shadowRoot.querySelector(".ir-state-pre").textContent), storedDocument.state);
    assert.deepEqual(documentCalls, [{ path: "/admin-api/admin/saved/42/document", method: "GET" }]);
    admin.remove();
});

test("admin import addresses a configured family even when it has no saved documents", async () => {
    asAdministrator();
    const admin = await mount();
    admin.uploadDocument();
    const dialog = admin.shadowRoot.querySelector(".ir-dialog");
    assert.equal(dialog.querySelector("select").value, "orders");
    const file = new window.File([JSON.stringify(storedDocument)], "broken.report.json", { type: "application/json" });
    dialog.querySelector('input[type="file"]').files = [file];
    dialog.querySelector(".ir-btn-primary").click();
    await settle(() => documentCalls.length > 0);
    assert.deepEqual(documentCalls, [{ path: "/admin-api/admin/orders/documents", method: "POST", body: storedDocument }]);
    await settle(() => !admin.shadowRoot.querySelector(".ir-dialog"));
    admin.remove();
});

// A listing row as the embedded report hands it to an action: the hidden key and the displayed columns.
const listedRow = { ID: 21, TITLE: "Regional", REPORT_NAME: "orders", OWNER: "grace-id", SCOPE: "Private" };
const notices = admin => [...admin.shadowRoot.querySelectorAll(".ir-banner-ok")].map(notice => notice.textContent);
const confirmationOf = admin => admin.shadowRoot.querySelector("dialog.ir-dialog-modal");
const decline = admin => confirmationOf(admin).querySelector(".ir-dialog-footer .ir-btn:not(.ir-btn-primary)").click();

test("publishing follows the row's scope: a private report becomes global and a global one private", async t => {
    asAdministrator();
    const admin = await mount();
    t.after(() => admin.remove());

    await admin.onAction({ command: "toggleGlobal", row: listedRow });
    await admin.onAction({ command: "toggleGlobal", row: { ...listedRow, SCOPE: "Global" } });

    assert.deepEqual(savedCalls, [{ isGlobal: true }, { isGlobal: false }]);
    assert.deepEqual(notices(admin), ["“Regional” is now global.", "“Regional” is now private to grace-id."]);
});

test("making a report the default asks first, and declining changes nothing", async t => {
    asAdministrator();
    const admin = await mount();
    t.after(() => admin.remove());

    let action = admin.onAction({ command: "makeDefault", row: listedRow });
    assert.match(confirmationOf(admin).querySelector(".ir-confirm-text").textContent,
        /^Make “Regional” the default report for everyone\?/);
    decline(admin);
    await action;
    assert.deepEqual(savedCalls, []);
    assert.deepEqual(notices(admin), []);

    action = admin.onAction({ command: "makeDefault", row: listedRow });
    submit(confirmationOf(admin).querySelector("form"));
    await action;
    assert.deepEqual(savedCalls, [{ isDefault: true }]);
    assert.deepEqual(notices(admin), ["“Regional” is now the default report."]);
});

test("the Make Default confirmation names its action on its button", async t => {
    asAdministrator();
    const admin = await mount();
    t.after(() => admin.remove());

    const action = admin.onAction({ command: "makeDefault", row: listedRow });
    const confirmation = confirmationOf(admin);
    assert.equal(confirmation.querySelector(".ir-dialog-title-text").textContent, "Make Default");
    assert.equal(confirmation.querySelector(".ir-btn-primary").textContent, "Make Default",
        "nothing is deleted, so the button must not say Delete");
    decline(admin);
    await action;
});

test("deleting asks first and says whose report goes; declining deletes nothing", async t => {
    asAdministrator();
    const admin = await mount();
    t.after(() => admin.remove());

    let action = admin.onAction({ command: "delete", row: listedRow });
    assert.match(confirmationOf(admin).querySelector(".ir-confirm-text").textContent,
        /^Delete grace-id.s report “Regional”\? This cannot be undone\.$/);
    assert.equal(confirmationOf(admin).querySelector(".ir-btn-primary").textContent, "Delete");
    decline(admin);
    await action;
    assert.deepEqual(deleteCalls, []);
    assert.deepEqual(notices(admin), []);

    action = admin.onAction({ command: "delete", row: { ...listedRow, SCOPE: "Global" } });
    assert.equal(confirmationOf(admin).querySelector(".ir-confirm-text").textContent,
        "Delete the GLOBAL report “Regional”? This cannot be undone.");
    submit(confirmationOf(admin).querySelector("form"));
    await action;
    assert.deepEqual(deleteCalls, ["/admin-api/21"]);
    assert.deepEqual(notices(admin), ["“Regional” deleted."]);
});

test("a row without a key and an unknown command do nothing, and a refused action shows the server's answer", async t => {
    asAdministrator();
    const admin = await mount();
    t.after(() => admin.remove());

    await admin.onAction({ command: "delete", row: { TITLE: "No key" } });
    await admin.onAction({ command: "delete", row: null });
    await admin.onAction({ command: "purge", row: listedRow });
    assert.equal(Boolean(admin.shadowRoot.querySelector(".ir-dialog")), false);
    assert.deepEqual([savedCalls, deleteCalls, documentCalls], [[], [], []]);
    assert.equal(Boolean(admin.shadowRoot.querySelector(".ir-banner-error")), false);

    await admin.onAction({ command: "toggleGlobal", row: { ...listedRow, ID: 22 } });
    assert.match(admin.shadowRoot.querySelector(".ir-banner-error").textContent, /HTTP 404/);
    assert.deepEqual(notices(admin), [], "a refused change is not announced as made");
});

test("an upload that is not JSON is refused before any request", async t => {
    asAdministrator();
    const admin = await mount();
    t.after(() => admin.remove());
    admin.uploadDocument();
    const dialog = admin.shadowRoot.querySelector(".ir-dialog");
    dialog.querySelector('input[type="file"]').files = [new window.File(["{"], "broken.report.json", { type: "application/json" })];
    dialog.querySelector(".ir-btn-primary").click();

    const errorBox = dialog.querySelector(".ir-dialog-error");
    await settle(() => !errorBox.hidden);
    assert.equal(errorBox.textContent, "The selected file is not valid JSON.");
    assert.deepEqual(documentCalls, []);
    assert.equal(Boolean(admin.shadowRoot.querySelector(".ir-dialog")), true, "the window stays open for another file");
});

test("a document download keeps the server's file name and falls back to the family's when there is none", async t => {
    const files = [];
    t.mock.method(window.HTMLAnchorElement.prototype, "click", function () { files.push(this.download); });
    asAdministrator();
    const admin = await mount();
    t.after(() => admin.remove());

    await admin.onAction({ command: "download", row: { ...listedRow, ID: 42 } });
    await admin.onAction({ command: "download", row: { ...listedRow, ID: 43 } });

    assert.deepEqual(files, ["orders.report.json", "Régional.report.json"]);
    assert.deepEqual(documentCalls, [
        { path: "/admin-api/admin/saved/42/document", method: "GET" },
        { path: "/admin-api/admin/saved/43/document", method: "GET" },
    ]);
});

test("the listing action opens the owner picker and closing it cancels the lookup", async t => {
    asAdministrator();
    const admin = await mount();
    const fetch = globalThis.fetch;
    let lookup;
    let finish;
    t.after(() => {
        globalThis.fetch = fetch;
        finish?.(json({ items: [] }));
        admin.remove();
    });
    globalThis.fetch = (url, options) => {
        if (!String(url).includes("/admin/users")) return fetch(url, options);
        lookup = options.signal;
        return new Promise(resolve => { finish = resolve; });
    };

    const listing = admin.shadowRoot.querySelector("interactive-report");
    listing.dispatchEvent(new CustomEvent("ir-action", { detail: {
        command: "reassign", row: { ID: 21, TITLE: "Regional", REPORT_NAME: "orders" },
    } }));
    const dialog = admin.shadowRoot.querySelector(".ir-dialog");
    assert.ok(dialog);
    assert.equal(lookup.aborted, false);
    dialog.querySelector(".ir-dialog-x").click();
    assert.equal(lookup.aborted, true);
    assert.equal(admin.shadowRoot.querySelector(".ir-dialog"), null);
});

test("owner reassignment searches the directory and applies the picked value", async () => {
    asAdministrator();
    users = directory;
    const admin = await mount();

    await admin.reassign(21, {
        TITLE: "Regional", REPORT_NAME: "orders", OWNER: "grace-id",
    });

    const dialog = admin.shadowRoot.querySelector(".ir-dialog");
    assert.ok(dialog);
    assert.match(dialog.textContent, /Current owner: grace-id/);
    const input = dialog.querySelector('input[type="text"]');
    assert.equal(input.value, "", "the picker starts empty so the directory can be browsed");
    await settle(() => dialog.querySelectorAll(".ir-users-item").length === 2);
    assert.deepEqual(
        [...dialog.querySelectorAll(".ir-users-item")].map(item => item.textContent),
        ["Ada Lovelaceada-id", "Grace Hoppergrace-id"]);

    input.value = "ada";
    input.dispatchEvent(new Event("input"));
    await settle(() => userSearches.length === 2);
    assert.equal(userSearches[1], "ada", "typing searches the server, debounced");
    await settle(() => dialog.querySelectorAll(".ir-users-item").length === 1);

    dialog.querySelector(".ir-users-item").click();
    assert.equal(input.value, "ada-id", "picking fills the identity field with the canonical value");

    submit(dialog.querySelector("form"));
    await settle(() => savedCalls.length === 1);
    assert.deepEqual(savedCalls, [{ owner: "ada-id" }]);
    await settle(() => !admin.shadowRoot.querySelector(".ir-dialog"));

    admin.remove();
    users = null;
});

test("a failed lookup is reported in the dialog and still allows free-form owner entry", async () => {
    asAdministrator();
    users = null;
    const admin = await mount();

    await admin.reassign(21, {
        TITLE: "Regional", REPORT_NAME: "orders", OWNER: "existing-id",
    });

    const dialog = admin.shadowRoot.querySelector(".ir-dialog");
    const errorBox = dialog.querySelector(".ir-dialog-error");
    await settle(() => !errorBox.hidden);
    assert.match(errorBox.textContent, /HTTP 404/, "the lookup failure is shown, not swallowed");
    assert.equal(dialog.querySelectorAll(".ir-users-item").length, 0);
    const input = dialog.querySelector('input[type="text"]');
    input.value = "typed-owner";
    submit(dialog.querySelector("form"));
    await settle(() => savedCalls.length === 1);
    assert.deepEqual(savedCalls, [{ owner: "typed-owner" }]);

    admin.remove();
});

test("the administrators editor edits the database list locally and saves it as a whole", async () => {
    asAdministrator();
    users = directory;
    administrators = { configured: ["ada-id"], database: ["grace-id"], managedByApplication: false };
    const admin = await mount();
    const initialCalls = administratorCalls.length;

    await admin.administratorsDialog();

    const dialog = admin.shadowRoot.querySelector(".ir-dialog");
    assert.ok(dialog);
    assert.deepEqual(administratorCalls.slice(initialCalls).map(call => call.method), ["GET"]);
    await settle(() => dialog.querySelectorAll(".ir-users-item").length === 2);
    assert.match(dialog.textContent, /Ada Lovelace \(ada-id\)/);
    assert.match(dialog.textContent, /Grace Hopper \(grace-id\)/);
    assert.equal(dialog.querySelector('button[aria-label="Remove ada-id"]'), null,
        "configured administrators cannot be removed here");

    dialog.querySelector('button[aria-label="Remove grace-id"]').click();
    assert.equal(dialog.querySelector('button[aria-label="Remove grace-id"]'), null);
    assert.equal(administratorCalls.length, initialCalls + 1, "removal is local until Save");

    const input = dialog.querySelector('input[type="text"]');
    input.value = "new-admin";
    dialog.querySelector(".ir-auth-add button").click();
    assert.ok(dialog.querySelector('button[aria-label="Remove new-admin"]'));
    assert.equal(input.value, "", "a typed identity is consumed by Add");

    dialog.querySelectorAll(".ir-users-item")[1].click();
    assert.ok(dialog.querySelector('button[aria-label="Remove grace-id"]'), "picking adds a directory entry");

    submit(dialog.querySelector("form"));
    await settle(() => administratorCalls.length === initialCalls + 2);
    const saved = administratorCalls.at(-1);
    assert.equal(saved.method, "PUT");
    assert.deepEqual(saved.body, { identities: ["new-admin", "grace-id"] });
    await settle(() => !admin.shadowRoot.querySelector(".ir-dialog"));
    assert.match(admin.shadowRoot.querySelector(".ir-banner-ok").textContent, /Administrator list saved\./);

    admin.remove();
    administrators = null;
    users = null;
});

test("saving a list that drops your own access asks first", async () => {
    asAdministrator("grace-id", "database");
    users = [];
    administrators = { configured: [], database: ["grace-id", "other-id"], managedByApplication: false };
    const admin = await mount();

    await admin.administratorsDialog();

    const dialog = admin.shadowRoot.querySelector(".ir-dialog");
    dialog.querySelector('button[aria-label="Remove grace-id"]').click();
    submit(dialog.querySelector("form"));
    await settle(() => admin.shadowRoot.querySelector("dialog.ir-dialog-modal"));
    const confirmation = admin.shadowRoot.querySelector("dialog.ir-dialog-modal");
    assert.ok(confirmation, "a confirmation opens before the list is saved");
    assert.match(confirmation.textContent, /Remove your own access\?/);
    assert.equal(administratorCalls.filter(call => call.method === "PUT").length, 0);

    submit(confirmation.querySelector("form"));
    await settle(() => administratorCalls.some(call => call.method === "PUT"));
    assert.deepEqual(administratorCalls.find(call => call.method === "PUT").body, {
        identities: ["other-id"],
    });

    admin.remove();
    administrators = null;
    users = null;
});

test("when the application decides administrators the editor is withdrawn", async () => {
    asAdministrator("app-admin", "application");
    administrators = { configured: ["ignored-id"], database: [], managedByApplication: true };
    const admin = await mount();

    assert.deepEqual(toolbarButtons(admin), ["Refresh", "Upload JSON…"],
        "the inert lists are not offered for editing");

    await admin.administratorsDialog();
    assert.equal(admin.shadowRoot.querySelector(".ir-dialog"), null, "no editor opens");
    assert.match(admin.shadowRoot.querySelector(".ir-banner-warn").textContent,
        /The application decides who administers reports/);

    admin.remove();
    administrators = null;
});

test("a disabled whoami endpoint yields packaged guidance instead of a bare listing error", async () => {
    whoami = null;
    whoamiStatus = 404;
    const admin = await mount();

    await settle(() => admin.shadowRoot.querySelector(".ir-banner-warn"));
    const banner = admin.shadowRoot.querySelector(".ir-banner-warn");
    assert.ok(banner, "the whoami-off guidance banner renders");
    assert.match(banner.textContent, /signed-in administrator/);
    assert.match(banner.textContent, /WhoamiEnabled/);
    assert.equal(whoamiCalls, 1,
        "the admin shell and its embedded report coalesce their identity request");

    admin.remove();
});

test("a non-administrator is told how administrators are decided", async () => {
    whoami = {
        authenticated: true,
        identity: "ordinary-user",
        isAdministrator: false,
        administratorSource: "none",
        administratorsManagedByApplication: false,
    };
    whoamiStatus = 200;
    const fallback = await mount();

    await settle(() => fallback.shadowRoot.querySelector(".ir-banner-error"));
    const banner = fallback.shadowRoot.querySelector(".ir-banner-error");
    assert.ok(banner, "the administrator-required banner renders");
    assert.match(banner.textContent, /Add your identity to InteractiveReport:Administrators/);
    assert.equal(fallback.shadowRoot.querySelector(".ir-banner-warn"), null);
    assert.match(fallback.shadowRoot.querySelector(".ir-admin-count").textContent, /ordinary-user/);
    fallback.remove();

    whoami = { ...whoami, administratorsManagedByApplication: true };
    const managed = await mount();
    await settle(() => managed.shadowRoot.querySelector(".ir-banner-error"));
    assert.match(managed.shadowRoot.querySelector(".ir-banner-error").textContent,
        /The application decides who administers reports/);
    managed.remove();
});

test("a real whoami failure presents the server problem and trace reference", async () => {
    whoami = {
        title: "Identity service failed",
        description: "Try again later.",
        traceId: "trace-admin-1",
    };
    whoamiStatus = 500;
    const admin = await mount();

    await settle(() => admin.shadowRoot.querySelector(".ir-banner-error"));
    const banner = admin.shadowRoot.querySelector(".ir-banner-error");
    assert.ok(banner);
    assert.match(banner.textContent, /Identity service failed/);
    assert.match(banner.textContent, /Try again later/);
    assert.match(banner.textContent, /trace-admin-1/);
    assert.doesNotMatch(banner.textContent, /WhoamiEnabled/);

    admin.remove();
    whoami = null;
    whoamiStatus = 404;
});
