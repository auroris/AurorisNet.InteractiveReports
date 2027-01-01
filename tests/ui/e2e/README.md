# Browser UI tests

Playwright tests that drive the packaged UI in Chromium against a real Workbench host.

```sh
npm run test:e2e
```

The shared configuration, `playwright.config.js`, starts a new Workbench process on `http://127.0.0.1:5042` for each run and never reuses a running one. It stores saved reports in `test-results/ui/workbench-saved.db`, so a run leaves `samples/Workbench/App_Data` alone.

Locators use accessible roles and labels through the elements' open shadow roots. The tests therefore use the UI as a user does and call no element methods.

| File | Covers |
|---|---|
| `accessibility.spec.js` | Axe over the grid, its menus, every window and every view, in English with the light theme and in French with the dark one. |
| `application.spec.js` | Report loading, a configured document, query, search, paging, changes of the element's attributes, a chart that follows the page's theme, CSV download, saved reports, the administration page, and what a non-administrator may do. |
| `builder.spec.js` | The Visualize dialog: line, series, scatter and bubble charts, KPI tiles and a calendar built through the gallery, their previews and data tables, and the saved views reloaded. |
| `calendar.spec.js` | Configuring a calendar, changing periods by keyboard, and opening an entry's edit link. |
| `composition-*.spec.js` | The engine through the browser and server together: operation order independent of the order in the document, a parent table's export against a table's own result, highlight precedence, pivots, format inheritance, rollback after a validation error, CSV content, and break totals across pages. |
| `host-fixture.js` | The host page's own React, Preact and Zone.js code, which `host-isolation.spec.js` bundles and loads beside the report. |
| `host-isolation.spec.js` | Report isolation alongside React, a second Preact runtime, and Zone.js in both load orders. |
| `lov-filter.spec.js` | Filtering through the value picker. |
| `packaged-pages.spec.js` | The packaged viewer and administration pages. |
| `parameters.spec.js` | Report parameters: the cutoff and its time zone, edits that wait for Apply, French period presets, exact decimals from loading to CSV, and one period and cutoff shared by several reports on a page. |
| `support.js` | Helpers that create temporary private saved reports, so a test can load a deep or hostile document through the UI. |

Tests give their saved reports random names and delete them in `finally` blocks, so they can run in parallel and leave little behind when one fails.
