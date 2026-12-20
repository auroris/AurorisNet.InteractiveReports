import assert from "node:assert/strict";

const layerKinds = {
    computed: ["compute", "computed"],
    filters: ["filter", "filters"],
    sorts: ["sort", "sorts"],
    breaks: ["break", "breaks"],
    aggregates: ["aggregate", "aggregates"],
    highlights: ["highlight", "highlights"],
    columns: ["select", "columns"],
    labels: ["labels", "labels"],
    formats: ["formats", "formats"],
};

export function composables(fields = {}) {
    return Object.entries(fields).flatMap(([property, value]) => {
        const spec = layerKinds[property];
        return spec && value !== undefined ? [{ kind: spec[0], [spec[1]]: value }] : [];
    });
}

export function reportState(input = {}, shape = null, terminal = {}) {
    const tables = {
        base: { from: "definition", composables: composables(input) },
    };
    let activeTable = "base";
    if (shape) {
        activeTable = shape.kind === "group" ? "groupBy" : shape.kind;
        tables[activeTable] = {
            from: "base",
            composables: [shape, ...composables(terminal)],
        };
    }
    return { activeTable, tables };
}

export function composableOf(doc, kind, tableId = doc.activeTable) {
    return doc.tables?.[tableId]?.composables?.find(item => item.kind === kind);
}

export function sourceComposableOf(doc, kind) {
    return composableOf(doc, kind, "base");
}

// A complete server result used by hydrated document loads and query-response mocks.
export function hydratedResult(state = {}, overrides = {}) {
    const document = { ...reportState(), page: { index: 1, size: 25 }, ...state };
    return {
        document,
        columns: [{ name: "ID", label: "ID", type: "number" }],
        rows: [{ ID: 1 }],
        page: document.page,
        totalRows: 1,
        aggregates: {},
        highlights: [],
        ignored: [],
        ...overrides,
    };
}

// Waits until asynchronous element work makes the condition true. A wait that runs out fails here and names its
// condition, so a missed wait reads as a timeout and not as a null dereference in a later assertion.
export async function settle(condition, attempts = 400) {
    for (let attempt = 0; attempt < attempts && !condition(); attempt++)
        await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(condition(), `timed out waiting for ${condition}`);
}
