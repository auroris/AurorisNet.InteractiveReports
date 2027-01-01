import { grid as gridStyles } from "../../src/client/.generated/styles.js";
import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { composableOf, hydratedResult, reportState, settle } from "./report-state-fixture.js";
import { reportControlNames } from "../../src/client/report/schema.js";

const window = new Window({ url: "https://host.example/dashboard" });
function Option(text = "", value = "", defaultSelected = false, selected = false) {
    const option = window.document.createElement("option");
    option.text = text;
    option.value = value;
    option.defaultSelected = defaultSelected;
    option.selected = selected;
    return option;
}
Object.assign(globalThis, {
    window,
    document: window.document,
    HTMLElement: window.HTMLElement,
    ShadowRoot: window.ShadowRoot,
    customElements: window.customElements,
    Option,
    Node: window.Node,
    requestAnimationFrame: callback => setTimeout(callback, 0),
});

// One managed report: a definition edit link plus per-column overrides on NOTES.
// The delivered default carries a stale sort on the restricted column, as a saved
// report from before the restriction would.
const json = value => new Response(JSON.stringify(value), {
    status: 200,
    headers: { "Content-Type": "application/json" },
});

const defaultDocument = {
    page: { index: 1, size: 25 },
    ...reportState({ columns: ["LABEL", "NOTES"], sorts: [{ col: "NOTES" }] }),
};
const resultFor = state => ({
    document: state,
    columns: [
        { name: "LABEL", label: "Label", type: "text" },
        { name: "NOTES", label: "Notes", type: "text" },
    ],
    // The hidden edit-link projection: ID rides the rows without column
    // metadata. The second row withholds its pencil through a NULL key.
    rows: [
        { LABEL: "first", NOTES: "keep", ID: 41 },
        { LABEL: "second", NOTES: null, ID: null },
    ],
    page: { index: 1, size: 25 },
    totalRows: 2,
    aggregates: { LABEL: { count: "2" } },
    highlights: [],
    ignored: [{ kind: "sort", detail: "column 'NOTES' is not sortable" }],
});

// Every request, so a test can read the document an edit posted or show that none was sent.
const requests = [];
globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    requests.push({ path, method: options.method ?? "GET", body: options.body });
    if (path.endsWith("/schema")) {
        return json({
            defaultState: defaultDocument,
            limits: { defaultPageSize: 25, maxPageSize: 100 },
            columns: [
                { name: "ID", label: "ID", type: "number" },
                { name: "LABEL", label: "Label", type: "text" },
                { name: "NOTES", label: "Notes", type: "text" },
            ],
            features: [...reportControlNames],
            capabilities: { aggregateFunctions: {}, expressionFunctions: [] },
            editLink: { urlTemplate: "/rows/{ID}/edit", label: "Edit row", target: "_self" },
            createLink: { url: "/rows/new", label: "New row", target: "_self", mode: "navigate" },
            columnOverrides: {
                NOTES: { hideLabel: true, sortable: false, filterable: false, helpText: "Free-form notes." },
            },
        });
    }
    if (path.endsWith("/whoami")) return json({ identity: "test-user" });
    const family = /^\/column-api\/([^/?]+)$/.exec(path)?.[1];
    if (family)
        return json([{ id: 1, reportName: family, title: "Default", isDefault: true, isGlobal: true }]);
    const document = /^\/column-api\/([^/?]+)\/(\d+|default)$/.exec(path);
    if (document) {
        return json({
            summary: { id: document[2] === "default" ? 1 : Number(document[2]), reportName: document[1], title: "Default", isDefault: true, isGlobal: true },
            result: resultFor(hydratedResult(defaultDocument).document),
        });
    }
    if (path.endsWith("/query")) {
        await heldQueries;
        return json(resultFor(JSON.parse(options.body)));
    }
    return new Response(null, { status: 404 });
};
// A promise a test sets to keep query answers back until it resolves it.
let heldQueries = null;

await import("../../src/InteractiveReport.Client.Json/Ui/dist/ir.js");

async function mount() {
    const report = document.createElement("interactive-report");
    report.setAttribute("report", "managed");
    report.setAttribute("api-base", "/column-api");
    document.body.append(report);
    await settle(() => report.shadowRoot?.querySelector("tbody tr.ir-row"));
    return report;
}

const menuLabels = report => [...report.shadowRoot.querySelectorAll(".ir-popup .ir-menu-item")]
    .map(item => item.textContent.replace("✓", "").trim());

test("the edit pencil leads every grid row and withholds itself on null keys", async () => {
    const report = await mount();

    const headers = [...report.shadowRoot.querySelectorAll("thead th")];
    assert.equal(headers[0].className, gridStyles.editHeading);
    assert.equal(headers[0].textContent.trim(), "", "the edit header shows no text");
    assert.equal(headers[0].getAttribute("aria-label"), "Edit row");

    const rows = [...report.shadowRoot.querySelectorAll("tbody tr.ir-row")];
    const first = rows[0].children[0];
    assert.equal(first.className, gridStyles.editCell);
    const anchor = first.querySelector("a.ir-cell-edit");
    assert.equal(anchor.getAttribute("href"), "/rows/41/edit", "the hidden ID builds the URL");
    assert.equal(anchor.getAttribute("aria-label"), `Edit row: ${rows[0].children[1].textContent}`,
        "the first visible value tells one row's pencil from the next");
    assert.equal(anchor.getAttribute("title"), "Edit row");
    assert.equal(!rows[1].children[0].querySelector("a"), true, "a NULL key withholds the pencil");

    // The grand-total row carries the leading cell too, keeping the Fn label in
    // the first data column.
    const total = report.shadowRoot.querySelector("tr.ir-grand-total");
    assert.equal(total.children[0].className, gridStyles.editCell);
    assert.equal(total.children[0].textContent.trim(), "");
    assert.match(total.children[1].textContent, /^Count:/);

    report.remove();
});

test("the create button joins the toolbar after Actions and dispatches ir-create from the element", async () => {
    const report = await mount();
    const events = [];
    // preventDefault keeps the anchor from navigating the test window away from the fixture.
    report.addEventListener("ir-create", event => { event.preventDefault(); events.push(event.detail); });

    const toolbar = report.shadowRoot.querySelector(".ir-toolbar");
    const create = toolbar.querySelector(".ir-createbtn");
    assert.equal(create.tagName, "A");
    assert.equal(create.getAttribute("href"), "/rows/new");
    assert.equal(create.textContent.trim(), "New row");
    assert.equal(create.parentElement.hidden, false);
    const order = [...toolbar.children];
    assert.equal(
        order.indexOf(create.parentElement) - order.indexOf(toolbar.querySelector("[part~=toolbar] > button[aria-haspopup=menu]")), 1,
        "the create control immediately follows Actions");

    create.click();
    assert.deepEqual(events, [{ url: "/rows/new" }], "the event escapes the shadow root to the host element");

    // The edit pencil's event reaches the host the same way, with the hidden key.
    const edits = [];
    report.addEventListener("ir-edit", event => { event.preventDefault(); edits.push(event.detail); });
    report.shadowRoot.querySelector("tbody a.ir-cell-edit").click();
    assert.equal(edits.length, 1);
    assert.equal(edits[0].url, "/rows/41/edit");
    assert.equal(edits[0].row.ID, 41);

    report.remove();
});

test("hideLabel blanks the header cell but keeps the accessible and menu name", async () => {
    const report = await mount();

    const notesTh = [...report.shadowRoot.querySelectorAll("thead th")].at(-1);
    const button = notesTh.querySelector("button[aria-haspopup=menu]");
    assert.equal(button.textContent.trim(), "", "no visible header text");
    assert.equal(button.getAttribute("aria-label"), "Notes", "the real label stays the accessible name");
    assert.equal(
        report.shadowRoot.querySelectorAll(`.${gridStyles.sortDirection}`).length, 0,
        "the stale sort on the restricted column draws no indicator");

    report.remove();
});

test("restricted columns lose sort, filter, and break entries but gain the help note", async () => {
    const report = await mount();

    const [, labelTh, notesTh] = [...report.shadowRoot.querySelectorAll("thead th")];
    notesTh.querySelector("button[aria-haspopup=menu]").click();
    const notesMenu = menuLabels(report);
    assert.equal(notesMenu.includes("Sort Ascending"), false);
    assert.equal(notesMenu.includes("Filter…"), false);
    assert.equal(notesMenu.includes("Control Break"), false);
    assert.equal(notesMenu.includes("Rename…"), true, "presentation entries survive");
    assert.equal(
        report.shadowRoot.querySelector(".ir-popup .ir-menu-note").textContent,
        "Free-form notes.");

    labelTh.querySelector("button[aria-haspopup=menu]").click();
    const labelMenu = menuLabels(report);
    assert.equal(labelMenu.includes("Sort Ascending"), true);
    assert.equal(labelMenu.includes("Filter…"), true);
    assert.equal(labelMenu.includes("Control Break"), true);
    assert.equal(!report.shadowRoot.querySelector(".ir-popup .ir-menu-note"), true, "no help configured, no note");

    report.remove();
});

test("sort and break pickers omit restricted columns while filters omit theirs", async () => {
    const report = await mount();

    report.shadowRoot.querySelector("[part~=toolbar] > button[aria-haspopup=menu]").click();
    [...report.shadowRoot.querySelectorAll(".ir-popup .ir-menu-item")]
        .find(item => item.textContent.includes("Sort…")).click();
    await settle(() => report.shadowRoot.querySelector(".ir-dialog select"));
    const sortOptions = [...report.shadowRoot.querySelector(".ir-dialog select").options]
        .map(option => option.value);
    assert.equal(sortOptions.includes("LABEL"), true);
    assert.equal(sortOptions.includes("NOTES"), false, "the sort picker omits the restricted column");
    report.shadowRoot.querySelector(".ir-dialog .ir-btn-cancel, .ir-dialog [aria-label='Close']")?.click();

    report.shadowRoot.querySelector("[part~=toolbar] > button[aria-haspopup=menu]").click();
    [...report.shadowRoot.querySelectorAll(".ir-popup .ir-menu-item")]
        .find(item => item.textContent.includes("Filter…")).click();
    await settle(() => report.shadowRoot.querySelector(".ir-dialog .ir-token-group"));
    const filterTokens = [...report.shadowRoot.querySelectorAll(".ir-dialog .ir-token-group")]
        .find(group => group.textContent.includes("Columns"));
    assert.equal(filterTokens.textContent.includes("Label"), true);
    assert.equal(filterTokens.textContent.includes("Notes"), false, "filter tokens omit non-filterable columns");

    report.remove();
});

// Opens a column's header menu and returns the named entry. A sorted header carries its direction glyph after the label.
const headerEntry = (report, column, label) => {
    const header = [...report.shadowRoot.querySelectorAll("thead th button[aria-haspopup=menu]")]
        .find(button => (button.getAttribute("aria-label") ?? button.textContent.trim()).startsWith(column));
    assert.ok(header, `the grid has a ${column} header`);
    header.click();
    const entry = [...report.shadowRoot.querySelectorAll(".ir-popup .ir-menu-item")]
        .find(item => item.querySelector(".ir-menu-label").textContent === label);
    assert.ok(entry, `the ${column} menu offers ${label}`);
    return entry;
};
const postedDocument = () => JSON.parse(requests.findLast(request => request.path.endsWith("/query")).body);
const queriesSent = () => requests.filter(request => request.path.endsWith("/query")).length;

test("header menu picks sort and hide the column in the active table's document", async t => {
    const report = await mount();
    t.after(() => report.remove());
    let completed = 0;
    report.addEventListener("ir-query-complete", () => completed++);
    const sent = queriesSent();

    headerEntry(report, "Label", "Sort Descending").click();
    assert.equal(queriesSent(), sent + 1, "a pick queries at once");
    assert.deepEqual(composableOf(postedDocument(), "sort").sorts, [{ col: "LABEL", dir: "desc" }],
        "a header sort replaces the sort order, the stale NOTES entry included");
    await settle(() => completed === 1);
    assert.equal([...report.shadowRoot.querySelectorAll("thead th")][1].getAttribute("aria-sort"), "descending");

    headerEntry(report, "Label", "Sort Ascending").click();
    assert.deepEqual(composableOf(postedDocument(), "sort").sorts, [{ col: "LABEL", dir: "asc" }]);
    await settle(() => completed === 2);

    headerEntry(report, "Label", "Hide Column").click();
    assert.deepEqual(composableOf(postedDocument(), "select").columns, ["NOTES"]);
    await settle(() => completed === 3);

    const last = headerEntry(report, "Notes", "Hide Column");
    assert.equal(last.disabled, true, "the last displayed column cannot be hidden");
    assert.equal(queriesSent(), sent + 3);
});

test("the header menu's Control Break adds the column to the active table's breaks", async t => {
    const report = await mount();
    t.after(() => report.remove());
    let completed = 0;
    report.addEventListener("ir-query-complete", () => completed++);

    headerEntry(report, "Label", "Control Break").click();
    assert.deepEqual(composableOf(postedDocument(), "break").breaks, ["LABEL"]);
    await settle(() => completed === 1);

    assert.deepEqual([...report.shadowRoot.querySelectorAll("tr.ir-break-header")].map(row => row.textContent.trim()),
        ["Label: first", "Label: second"]);
    assert.equal(report.shadowRoot.querySelectorAll("thead th").length, 2,
        "the break column moves from the header row into the group headings");
});

test("a column whose Control Break is still on its way to the server offers Remove Control Break", async t => {
    const report = await mount();
    t.after(() => report.remove());
    let completed = 0;
    report.addEventListener("ir-query-complete", () => completed++);
    let answer;
    heldQueries = new Promise(resolve => { answer = resolve; });
    t.after(() => { heldQueries = null; answer(); });
    const sent = queriesSent();

    headerEntry(report, "Label", "Control Break").click();
    assert.equal(queriesSent(), sent + 1);
    // A break column loses its header once the answer is drawn. Until then the header is still there, and
    // its menu reads the working document, where the column already breaks.
    const remove = headerEntry(report, "Label", "Remove Control Break");
    assert.equal(remove.classList.contains("ir-checked"), true, "the entry is ticked");
    remove.click();
    assert.equal(queriesSent(), sent + 1, "the second pick waits for the answer in flight");

    answer();
    await settle(() => completed === 2);
    assert.equal(queriesSent(), sent + 2, "one follow-up query carries the second pick");
    assert.deepEqual(composableOf(postedDocument(), "break").breaks, [], "and it has no break left");
    assert.equal(report.shadowRoot.querySelectorAll("tr.ir-break-header").length, 0);
    assert.equal(report.shadowRoot.querySelectorAll("thead th").length, 3, "the Label header stays");
    headerEntry(report, "Label", "Control Break");
});

test("a host hides the definition's edit and create links with null and brings them back with undefined", async t => {
    const report = await mount();
    t.after(() => report.remove());
    const pencil = () => report.shadowRoot.querySelector("tbody a.ir-cell-edit")?.getAttribute("href") ?? null;
    const create = () => report.shadowRoot.querySelector(".ir-createbtn")?.getAttribute("href") ?? null;
    const headers = () => report.shadowRoot.querySelectorAll("thead th").length;
    const sent = requests.length;
    assert.deepEqual([pencil(), create(), headers()], ["/rows/41/edit", "/rows/new", 3]);
    assert.equal(report.editLink, undefined, "the element starts without an override");

    report.editLink = null;
    report.createLink = null;
    assert.deepEqual([pencil(), create(), headers()], [null, null, 2], "the pencil column goes with its link");
    assert.equal(report.editLink, null);
    assert.equal(report.createLink, null);

    report.editLink = undefined;
    report.createLink = undefined;
    assert.deepEqual([pencil(), create(), headers()], ["/rows/41/edit", "/rows/new", 3]);

    report.editLink = { urlTemplate: "/host/rows/{id}" };
    report.createLink = { url: "/host/rows/new" };
    assert.deepEqual([pencil(), create()], ["/host/rows/41", "/host/rows/new"], "an override replaces the definition's link");
    assert.equal(requests.length, sent, "link changes repaint the report without a request");
});
