# Review of the visualization proposal, revision 1

Record of the review that shaped revision 2 of [the specification](../VISUALIZATIONS.md). It refers to revision 1 (commit e752c0f) and is not instructions for implementation: workers follow the specification and their brief only.

Reviewed against the tree at e752c0f, read-only. Code references are `file:line` in that tree. Preact and esbuild statements are from my knowledge of Preact 10.x and esbuild, not from running them here; where I am not certain I say so.

## Verdict

**Do not approve as written; approve the direction.** The feature set, the closed-vocabulary stance, the hard error for charts and the "preview never adopts" rule are right. Five things have to change before work starts:

1. The compatibility story loses users' chart labels, formats and sorts on first edit (section 2).
2. The calendar is modelled as a shape, which contradicts the engine's operation order and switches off edit links and useful search (section 7).
3. The range predicate, its default and its time-zone definition are wrong or undefined (section 7).
4. `values` cannot express today's default chart, Row Count (section 2).
5. Phase 0's code-splitting plan does not do what the doc says and is not needed (section 9).

On Preact itself: the isolation claims are essentially correct and Preact is a low-risk choice for host pages. The case that it is *necessary* is overstated, and the doc bundles a pilot with a standing migration commitment. Recommend: Preact confined to `ir.js`, used only by the builder and calendar, no shared chunk, no migration promise, stronger gates. Details under section 9.

Severity: **blocking** = fix in the doc before implementation; **important** = fix before the phase that touches it; **minor** = take or leave.

---

## Where things stand

**minor — mostly accurate.** Verified: `chartDialog` (`src/client/report/dialogs/view.js:261`), `BindChart` (`ShapeBindingRules.cs:84`), two-column plan (`ComposableSqlPlanner.cs:289`), `DATE_TRUNC` limited to DAY/MONTH/YEAR (`ExprDateRules.cs` `TruncUnit`), CSS-class field hiding (`ir.css:910`). Two corrections:
- "caps the result at `maxChartPoints`": the query fetches `MaxChartPoints + 1` as a sentinel (`ComposableTerminalQueryComposer.cs:80-83`) and the executor throws from the count (`ReportExecutor.cs:477`). Say "fails above", not "caps".
- "`src/browser-server` mirrors every step": it already diverges. Its `DATE_TRUNC` returns date-only text and silently treats any unknown unit as `day` (`src/browser-server/expressions/emitter.js:204-217`); Core's SQLite emitter returns `datetime(..., 'start of …')` (`ExprFunctionEmitter.cs:359-363`). Adding WEEK/QUARTER to Core only would make the demo bucket by day without an error. Make the JS emitter throw on unknown units as part of phase 3.

## Decisions at a glance

**important — "A new `calendar` feature gates the calendar" overstates it.** Only `download` and `savedReports` are enforced by the server; every other token just hides controls (`docs/API.md:126`). Say the same for `calendar`, so nobody reads it as an access control.

## 1. The visualization builder

**important — preview skips `ir-before-query`, so it does not show "exactly what Apply will show".** Every real query dispatches a cancelable `ir-before-query` whose listener may rewrite the document (`src/client/report/element.js:757-778`). A separate request path either bypasses host rewrites (preview differs from Apply) or fires the event for traffic hosts do not expect. *Change:* dispatch it with `source: "preview"` and honour cancel and rewrites; document the new source value.

**important — too many preview switches.** An element attribute (`preview="manual"`), a definition setting (`visualizationPreview: false`) and an open question about the default. *Change:* one definition setting, `visualizationPreview: "auto" | "manual" | "off"`, delivered in the schema payload; drop the attribute (it also adds to `observedAttributes`, `element.js:1157`). Default `manual` until there is load data; a preview on a pivot ancestor also reruns pivot-key discovery.

**minor — phase 1 is not "no protocol change".** The preview setting is a definition and schema-payload change, mirrored in browser-server.

**minor — draft table id.** For a new view the table id is allocated at apply time (`createView`, `state.js:883-893`). The preview draft must allocate the same id, or error paths (`tables.chart…`) will not match the applied document.

**minor — gallery semantics.** "Toggle button in a radiogroup" mixes two patterns. Use `role="radio"` + `aria-checked` with roving tabindex. Give the preview region `aria-busy` while loading and a polite live summary ("12 points" or the error), otherwise the debounce makes it silent or chatty.

**Keep:** one dialog, slot values preserved across type switches, own `AbortController`, never calling `adopt`, errors tied to slots (the server already keeps structured paths: `InteractiveReportServer.cs:1958-1962`).

## 2. The generalized chart composable

**blocking — Compatibility: first edit detaches labels, formats, sorts and child-table references.** Legacy metric outputs are named `__count`, `v0` or the value column (`ReportResultColumns.cs:36-45`; client mirror `chart-view.js:24`, `state.js:1493-1498`). The new form names outputs by metric id (`ir4`). "The builder writes `values` whenever it saves" therefore renames the output on the first edit, and `pruneRetiredChartOutputs` (`state.js:1511-1517`) will treat `v0` as retired and *delete* the labels, formats, sort, highlights and descendant references that pointed at it. That is the opposite of "existing per-view labels and formats stay attached". *Change, pick one:* (a) the builder keeps writing `value`/`fn` whenever the chart has exactly one metric and no id-dependent feature, and uses `values` only for two or more metrics, scatter, bubble and KPI; or (b) define a rename step (`v0` → new id) across labels, formats, sorts, select, highlights, filter and compute expressions of the table and its descendants, with tests. (a) is much less work and keeps one-metric documents readable by older servers.

**blocking — Shape: `values` cannot express Row Count.** Today's default chart is `fn: "count"` with no column (`ShapeBindingRules.cs:122-129`). `MetricRule.Col` is a required non-empty string (`ReportState.cs:138-146`), and `BindMetrics` drops a metric with an unknown column as *ignored*, not as an error (`ShapeBindingRules.cs:54-60`). *Change:* specify `{ id, fn: "count" }` with `col` absent for charts, make an unknown chart metric column an error, and update the schema's metric definition.

**important — `fn` optional on the shared `MetricRule`.** `Values` and `MetricRule` are shared with Group and Pivot (`ReportState.cs:71`). Making `Fn` nullable must not make a missing `fn` valid there (today it deserializes to the enum default). *Change:* state that group and pivot reject a metric without `fn`, with a test; or give chart values their own type.

**important — positional assumptions about "label, metric" are spread through the code and are not all in the work list.** `ShapeSorts` uses `schema.Columns[0]` and `[1]` (`ComposableTerminalQueryComposer.cs:310-314`); the pie negative check uses `Columns[1]` (`ReportExecutor.cs:484`); `ValidChart.Label` is non-null everywhere, including `ColumnFromInfo` (`ComposableSqlPlanner.cs:649`); CSV label lookup uses `table.Schema[1]` and `shape.Value` (`CsvReportPresentation.cs:283-286`); the demo does the same (`src/browser-server/presentation.js:60`). With a series column, column 1 is the series, so "sort by value" would sort by region and the pie check would test the wrong column. *Change:* carry roles (label, series, metric id) on the compiled shape and resolve by role; list these sites in section 8. Note the Output-contract sentence "downloads and GraphQL can read them without the composable" is not how downloads work today.

**important — `sort.by: "value"` is undefined for several metrics or a series.** Which metric? With a series, ordering labels by total needs a windowed sum or a join, and it conflicts with "order by label then series". *Change:* allow value sort only with one metric and no series in this pass, or add `sort.value: <metric id>` and name the SQL. Bind an error otherwise.

**important — `ReportStateResolver` copies composables field by field** (`ReportStateResolver.cs:99-121`). Any new field not added there is dropped silently on every request, with no error. Add it to section 8 with a round-trip test over every new field (`bucket`, `weekStart`, `series`, `stack`, `hole`, `targets`, the calendar fields, `range`).

**minor — unspecified binder rules.** `series` must differ from `label`; a series must not be `other`; scatter x and y may be the same column only because outputs are id-named; the `_metric` collision suffix (`ReportResultColumns.cs:43`) needs a rule for ids. `maxChartSeries` should be counted in memory from the returned rows (at most `maxChartPoints + 1`), not with another query.

**minor — default point limit versus series.** `MaxChartPoints` defaults to 1000 (`ReportDefinition.cs:159`). Twelve series leave 83 labels; a year of daily buckets over five regions fails. Make the message say "label × series = n" and mention it in the user guide. The same 1000 is small for an each-row scatter.

**minor — cut `targets` from this pass.** A constant in a saved document is rarely the right home for a target, it is keyed by metric id (so it cannot attach to a legacy metric and needs pruning), and open question 1 may replace it. KPI tiles are useful without it.

**minor — older servers.** Unknown JSON members are ignored (`IrJson.cs:17`), so an older server given `bucket` draws an unbucketed chart with no error. Acceptable, but say so in the upgrade notes, and publish the updated `report-document.schema.json` (which has `additionalProperties: false`) in the same release, or configured files with new fields fail editor validation.

**Keep:** one `chart` kind, the type-by-field table, long form for series, the rule that a composable may not carry both forms, the engine never rewriting stored documents.

## 3. Date bucketing

**important — "gains WEEK and QUARTER for all four dialects" needs the SQL written down; two of the obvious choices are wrong.**
- SQL Server: do not use `DATEPART(weekday)` (depends on `SET DATEFIRST` and language) or `DATETRUNC` (2022+ only; the existing code targets 2012+ with `DATEFROMPARTS`, `ExprFunctionEmitter.cs:528-548`). Use day arithmetic from a fixed Monday: `DATEADD(day, -(DATEDIFF(day, '19000101', d) % 7), CAST(d AS date))`. Quarter: `DATEFROMPARTS(YEAR(d), (DATEPART(quarter, d) - 1) * 3 + 1, 1)`.
- Oracle 11g+: `TRUNC(d, 'IW')` is Monday and NLS-independent; `'DAY'`/`'D'` follows `NLS_TERRITORY` and must not be used. Sunday start: `TRUNC(d + 1, 'IW') - 1`. Quarter: `TRUNC(d, 'Q')`.
- PostgreSQL: `date_trunc('week', d)` is Monday; Sunday is `date_trunc('week', d + interval '1 day') - interval '1 day'`. `'quarter'` exists.
- SQLite: there is no `start of week` or `start of quarter` modifier. Monday: `date(d, 'weekday 0', '-6 days')`; Sunday: `date(d, 'weekday 6', '-6 days')`; quarter by month arithmetic from `strftime('%m')`.

**important — week start has no place in `DATE_TRUNC('WEEK', d)`.** The doc reuses `EmitDateTrunc` for a bucket that takes `weekStart`, and also exposes WEEK in the expression language, which has no such argument. *Change:* expression-language WEEK is ISO Monday, documented; the bucket path calls a shared internal helper that takes the start day. Also note `EmitDateTrunc` takes expression AST nodes and an `EmitContext` (`ExprFunctionEmitter.cs:334`), while `ComposableSqlPlanner.Chart` works on physical columns; the simplest reuse is to lower the bucket as an internal computed column beneath the group.

**important — time zone claim holds only for naive date types.** `timeZone` is applied on Oracle and PostgreSQL only and is "deliberately ignored" on SQL Server and SQLite (`ReportConnectionManager.cs:304-320`, `ReportDefinition.cs:86-93`). `DateTimeOffset` columns are also kind `date` (`ColumnModel.cs:41`): on SQL Server `YEAR()`/`MONTH()` of a `datetimeoffset` use each row's own offset; on PostgreSQL `timestamptz` follows the session. *Change:* state the rule per type, and add live tests for `datetimeoffset` and `timestamptz` labels next to the Sunday and year-turn cases.

**important — gap filling must use civil-date arithmetic.** The client parses date text into a *local* `Date` (`src/client/report/render/format.js:189-203`). Stepping buckets by milliseconds or local setters breaks across DST changes, and some zones have no local midnight on the change day. *Change:* generate bucket sequences from year/month/day integers (or `Date.UTC`), never from local time. Fill only when the sort is by label. Say what happens when filling would exceed `maxChartPoints` (suggest: do not fill, show a note).

**Keep:** week start stored in the document, server returns the bucket's first instant and the client formats it, zero versus gap by aggregate.

## 4. Multi-series charts

**important — do not rely on row order to pivot.** A table-local sort suppresses the chart's own ordering (`hasTerminalSort`, `ComposableTerminalQueryComposer.cs:307`), and "sort by value" reorders too. *Change:* the client pivots with a map keyed by label and series; order is only a display matter. Assign series colours by sorted series value, not first appearance, so a filter does not reshuffle the legend.

**minor — accessibility of colour.** Eight palette colours are the only series cue. Vary line dash or point shape for lines, and keep the label × series data table (good). `stack: "percent"` with negative values needs a rule (suggest the same error as pie).

## 5. Scatter and bubble

**minor.** Each-row scatter has no ordering key and a 1000-row default cap that fails rather than samples; say so in the builder ("too many rows to plot; filter or aggregate by a label"). Bubble sizes must reject negatives like pie does.

## 6. KPI tiles

**minor.** A group cannot stand in for this (a group requires a dimension, `ComposableTableCompiler.cs:467`), so a label-less chart type is reasonable, but it is where the non-null `ValidChart.Label` assumption bites first. See the `targets` comment in section 2. The bar next to "82 % of 250,000" is decorative; mark it `aria-hidden`.

## 7. The event calendar

**blocking — Composable: modelling the calendar as a shape contradicts the engine and breaks three stated behaviours.** The fixed order is shape first, then computed columns, filters, labels, request search (`docs/ARCHITECTURE.md`, "Operation order"; search is wrapped around the active table's finished relation, `ComposableTableCompiler.cs:112-116`). A calendar shape that projects four columns means:
- the calendar table's own filters and the toolbar search see only start, end, title and category, not "the same chips they use on the grid";
- edit links are disabled: edit-link columns are projected only when `plan.ShapeCount == 0` (`ComposableTableCompiler.cs:151`), so "exactly as the grid's pencil does" is not available to any shape;
- a child table `from` the calendar inherits a four-column relation with no range, which has no use.

A calendar does not change the relation; it is a way to draw rows. *Change:* make `calendar` a table-local presentation composable (like `select`/`sort`), not a shape. The relation, filters, search across all text columns and the existing edit-link path keep working; the terminal projection is the four role columns plus edit-link columns; ordering is start then title; the cap is `maxCalendarEvents`. That removes `CanonicalCalendarShape`, `BoundCalendarRelation` and `ComposableSqlPlanner.Calendar` from section 8. State which other local composables are ignored on a calendar table (sort, select, breaks, aggregates, page) and whether highlights colour entries.

**blocking — The request range: the predicate does not implement the stated semantics.** "A row whose end is … earlier than its start is a single-day entry", but `COALESCE(end, start) >= :from` excludes such a row when its bad end falls before `from`. *Change:* `start < :to AND CASE WHEN end IS NULL OR end < start THEN start ELSE end END >= :from`. Also specify:
- parameters are bound as typed dates through the same path as `TO_DATE`, not as strings (Oracle `NLS_DATE_FORMAT`; SQLite compares date text lexically; a `datetimeoffset` column compared with a naive parameter is compared at UTC on SQL Server);
- behaviour for date-only end columns (inclusive last day) versus timestamp ends;
- the columns stay unwrapped on the left side so an index can be used.

**blocking — The request range: default window and time zone are not computable as written.** "The month containing `NOW()` in the definition's time zone": `NOW()` is a UTC instant bound as a parameter (`ExprFunctionEmitter.cs:276-280`), and `timeZone` is an engine-syntax string applied only on Oracle and PostgreSQL. .NET cannot turn `+13:00` or an Oracle region name into a month boundary reliably, and SQL Server and SQLite have no zone at all. *Change:* `range` is a pair of plain civil dates with no zone; the browser's local date decides "today" and the opening period; when `range` is absent the server uses the UTC month of the request instant, documented as such; GraphQL callers who care pass `range`.

**blocking — The request range: three contradictions to resolve.**
- "Not saved, like `page`": `page` *is* part of the document and its schema (`schemas/report-document.schema.json:59`, `ReportStateResolver.cs` `Resolve`). The server must strip `range` in save and update and from configured files; do not rely on the client.
- "Ignored, and rejected if present" for non-calendar tables: pick one. Ignore it (and do not echo it), or every view switch, preview and `ir-before-query` rewrite has to remember to delete it.
- "Omitted means current month" versus "a download covers the whole filtered result": the download route posts no range (`InteractiveReportFileDownloadExtensions.cs:158`). State that downloads never apply a range, default or not.

**important — Limits: reuse the existing truncation signal.** Every query already returns `TotalRows`, and truncation is already expressed as `TotalRows > Rows.Count` (`InteractiveReportGraphQLSchema.cs:246`, `InteractiveReportServer.cs:1801`). Drop the new `range: { truncated, total }` result member (it also reuses the request's field name for a different thing). Generalize the `chartTerminal` flag (`ComposableTerminalQueryComposer.cs:38,80`; `ReportExecutor.cs:457,532`) into "unpaged terminal with a cap and a policy (fail or truncate)". Truncating by start empties the *end* of a month; the view should mark days after the last returned start as not loaded, not as empty.

**important — column policy.** Definitions can mark columns `filterable: false` or `sortable: false` (`ColumnPolicy.cs`). The range is a filter on `start`/`end` and the calendar sorts by `start` and `title`. Decide and state whether such columns may be bound; I would refuse them at binding with a path error.

**important — Interaction: `{date}` in `createLink`.** Startup validation rejects any brace in `createLink.url` (`ConfigurationReportDefinitionStore.cs:368-390`) and the class is documented as a constant URL (`ReportDefinition.cs:259-266`). Add: validation change (only `{date}` allowed), client substitution with URL encoding, the date in the `ir-create` event detail for event mode, and the existing create-link tests (`tests/ui/ir-create-link.test.js`).

**important — Interaction and accessibility: keyboard model inside day cells is missing.** A `role="grid"` cell holding entry links and a "+4 more" button needs a stated way to reach them (Enter to move into the cell, Escape back, or roving focus through entries). After Page Up/Down the grid is refetched; say that focus returns to the same day of the new month and that the new period and loading state are announced. Category must not be colour-only, and the chart palette is tuned for fills: the mockup's single-day entries (coloured edge on a tint, dark text) are right, but its multi-day bars put white text on the palette fill (`visualization-mockups.html:76`), which will fail contrast on `--ir-chart-4` (`#eda100`, `ir.css:28`). Use the edge-and-tint treatment for bars too.

**important — security rules to write down.** Category values map to a palette index only; they never become class names, CSS variables or style text. Entry links reuse the grid's URL handling (`render/column-renderers.js:26`), not a new template path. Titles render as text nodes only.

**minor — `weekStart`.** `Intl.Locale` week info is not available in every browser (Firefox lacked it the last time I checked; unsure of its current state), so "fall back to Monday" is wrong for most US users there; fall back to a small region table. The same field name means "stored, default Monday, changes data" on charts and "optional, locale default, drawing only" on calendars; say so in the schema descriptions.

**minor — LOV.** The list-of-values route compiles the posted document's active relation (`element.js:491-513`). State whether a category chip's value list is limited by the range (suggest not).

**minor — public surface.** `ir-range-change` is enough for a first release; defer `report.calendarDate` and `report.calendarLayout` until open question 4 is settled, since public properties are permanent.

**Keep:** read-only calendar, no third-party library, list layout as the accessible form, `from` inclusive and `to` exclusive, the 400-day bound, truncation rather than failure.

## 8. Cross-cutting work

**important — missing rows.** Add: `ReportStateResolver` copy (above); the role-based lookups listed under section 2; `StateStructureValidator` limits for the new strings and maps; structured error paths consumed by the client (`core/api.js` reads only title/description/details today); `scripts/build-demo.mjs:62-63` (copies `ir.js` and `ir-chart.js` by name); the `.csproj` existence checks (`InteractiveReport.Client.Json.csproj:29,32`); `docs/EMBEDDING.md:17`; server-side stripping of `range` on save; published JSON schema; the definition-settings payload in both servers; `tests/ui` loader if JSX is used (section 9).

**minor — cost of parity.** Every engine change is written twice (C# and `src/browser-server`). That roughly doubles phases 2 to 5 and should be visible in the plan.

## 9. Rendering approach: Preact

**blocking — "The one real hazard": option 1 (code splitting) does not work as described and is unnecessary.**
- esbuild's `splitting` does not let you put "Preact in one shared chunk". It emits a chunk for every set of modules shared between entry points, with hashed names. `ir-admin.js` bundles the whole report element (`src/client/ir-admin.js:12-15`), so nearly all of `ir.js` would move into shared chunks and `ir.js` would become a stub that imports them. A hash-free `chunkNames` collides as soon as there are two chunks. (From my knowledge of esbuild; confirm with a trial build before relying on either statement.)
- Consequences for hosts: more than one request for what is one file today; anyone who copies `ir.js` elsewhere breaks (the demo script does exactly this, `scripts/build-demo.mjs:62-63`); stale hashed chunks are embedded by the `Ui\dist\*` wildcard (`.csproj:15`) unless the folder is cleaned; module-level singletons such as the dialog registry become shared between `ir.js` and `ir-admin.js`, which is a behaviour change nobody asked for.
- The hazard exists only because the doc puts calendar components in a lazy `ir-calendar.js`. The calendar is DOM and CSS with no library; put it in `ir.js`. Then one rule removes the hazard: **only `ir.js` (and `ir-admin.js`, which contains it) may import Preact; `ir-chart.js` never does.** Each entry is then self-consistent, and the first one to register the element wins (`ir.js:14`), as today.
*Change:* delete phase 0's build change and the `ir-calendar.js` bundle; keep a size budget; add a build check that `ir-chart.js` contains no Preact.

**important — the necessity argument is overstated; present it as a choice.** "It would mean writing our own diffing and focus preservation" is not so for these two components. In the builder, the gallery is static, slot rows change only on a type switch (focus is then in the gallery), and the preview has no focus inside it. In the calendar, a full redraw on navigation plus "refocus the cell with this date" is a few lines. Both are within reach of `el()` at about the size of the existing dialogs. Preact makes the code nicer; it is not required. The real costs are a second rendering style in the codebase for good (the "grid last" migration is unlikely to finish), the first UI runtime shipped into host pages, and test and build changes. Say this plainly and let the owner choose; the feature plan should not depend on the answer (see section 11).

**important — drop the migration commitment (Recommendation, item 4).** Approve Preact for the builder and calendar only. Decide on existing components after both have shipped and been embedded in real host pages. This answers open question 6.

**important — JSX breaks the unit-test setup.** `npm run test:unit:run` runs `node --test tests/ui/*.test.js`, which imports `src/client/**` directly under happy-dom (`package.json`; e.g. `tests/ui/ir-api.test.js:4`). Node cannot import `.jsx`. *Change:* either write components with `h()` calls (close to today's `el()`, no build or test change, and no `jsx-runtime` import), or add a loader and list it as work. I would use `h()`.

**important — the isolation table is right in substance; tighten four rows.**
- *Globals.* Correct for core and hooks as far as I know: no `window` properties. Not mentioned: Preact stores private expando properties on the DOM nodes it manages and on its container, and (in recent 10.x releases, I believe from about 10.19) stamps a private property on each native `Event` it handles. Those events are composed and reach host listeners. Harmless, but the claim "adds no new surface the host can reach" should say "apart from private properties on our own nodes and on events that pass through them". I am not certain of the exact property names or the version.
- *Event handling.* Correct: listeners go on the elements, no delegation. Add the developer rule that `onChange` is the native `change` event (fires on commit), unlike React; use `onInput`.
- *DOM ownership.* "Dialog bodies from `openDialog` are such containers" is true only when the owner root is a `ShadowRoot`; otherwise the dialog mounts in `document.body` (`src/client/core/dialog.js:230`). State that Preact renders only when the mount is a shadow root, or confirm the fallback is unreachable in production.
- *Content Security Policy.* Correct. Add: styles are set through object `style` props (CSSOM), never style attributes built from strings; the mockup's inline `style="width:82%"` must not be copied as is.
- Add a row, *Injection*: ban `dangerouslySetInnerHTML` and `ref`-based `innerHTML` in source by lint (a check on the output cannot work, because Preact's own code contains that name). The client's rule today is "report data never passes through innerHTML" (`src/client/core/dom.js` header); JSX does not stop a `javascript:` URL in `href`, so links go through the existing URL helper.
- Add a row, *Failure*: an exception thrown while rendering unmounts the tree. Wrap each root in an error boundary that reports through `w.showError`, or a bad row leaves an empty dialog.
- Add a row, *Zone.js*: Angular hosts patch `Promise`, timers, `requestAnimationFrame` and `addEventListener`. Preact schedules renders on microtasks and effects on animation frames, so each state change can trigger host change detection. The existing code has the same exposure through its listeners, so this is a matter of degree, but it is the one host interaction worth measuring.

**important — the gates would not catch the failures the owner fears.** `Object.keys(window)` misses non-enumerable properties, prototype patches, listeners and style injection. *Change:* add (1) a spy on `document`/`window` `addEventListener` that records what is added between loading `ir.js` and closing the builder, compared with the pre-Preact baseline; (2) a `MutationObserver` on the document asserting no nodes or attributes are added outside the element's shadow root and its dialogs; (3) `document.head` and `document.adoptedStyleSheets` unchanged; (4) an Angular (zone.js) fixture beside React and Preact, counting change-detection runs while the builder is used; (5) the fixture's other-version Preact loaded both before and after `ir.js`.

**minor — Alternatives considered.** The Lit entry describes `LitElement`. `lit-html` alone is a template renderer with no base class or lifecycle, needs no JSX or loader, and fits the existing controller-plus-render-functions structure better than hooks do. It deserves a fair row. (I believe lit-html records its version on `globalThis.litHtmlVersions`, which counts against it on this owner's criterion; verify.) The React entry is wrong on the stated ground: React 17+ delegates to its root container, which would sit inside our shadow root; size is the reason to reject it.

**minor — Size.** "Roughly 5 KB" for core plus hooks is about right from memory (I would expect 5 to 6 KB gzipped); measure it and put the number in the CI budget. Drop the signals paragraph; nothing here needs it.

**Keep:** private bundling with no `preact/compat` and no peer dependency, never importing `preact/debug` or `preact/devtools`, `render(null, container)` on disconnect, the multi-framework fixture, the size budget.

## 10. Testing

**important — add.** Saved-report fixtures: a legacy chart with a label and format on `v0`, edited in the builder, must keep both (the blocking item in section 2). Round-trip of every new field through `ReportStateResolver`. A `range` posted to save is not stored. `datetimeoffset`/`timestamptz` buckets and range edges. A calendar row with end before start at the range edge. DST-day gap filling in a zone that changes at midnight. Download of a calendar ignores the range.

## 11. Delivery phases

**important — the order puts the largest risk first and the headline feature behind it.** Phase 0 (build change), then phase 1 (rewrite a working dialog in a new framework), before any new capability. *Change:*
1. Date bucketing first: server-only plus one select in the existing dialog, immediately useful, and it settles the dialect work.
2. Calendar second, engine and view, as a local presentation composable.
3. Builder third, with Preact or `el()` according to the section 9 decision, over the chart types that exist by then.
4. `values`, series and stacking; then scatter and bubble; then KPI.
No phase 0. "Independently shippable" is not true of phase 2 as written, since the calendar is configured only through the phase 1 builder.

## 12. Open questions

- Q2 (series overflow): fail, as proposed. "Other" needs a ranking subquery in four dialects and the demo.
- Q4 (pinned date): defer, with the JS properties.
- Q5 (preview default): manual, via the single setting proposed above.
- Q6 (Preact scope): confined to builder and calendar; see section 9.

## Mockup (visualization-mockups.html)

**minor.** Static and self-contained (one inline script, no network). It uses inline `style` attributes, and white text on palette fills for multi-day bars (line 76); neither should carry into the implementation (CSP and contrast comments above).
