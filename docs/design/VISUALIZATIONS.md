# Visualization redesign

Status: draft for review, 2026-12-09. Nothing here is implemented yet.

This proposal replaces the single-series chart with a family of visualizations, adds an event calendar, and rebuilds the dialog that defines them. It names the protocol changes, the engine seams each feature touches, and an order of delivery. A static mockup of the builder, the calendar and the KPI tiles is in [visualization-mockups.html](visualization-mockups.html); open it in a browser.

## Where things stand

The Chart view is a server-side shape. `chartDialog` in `src/client/report/dialogs/view.js` writes one `chart` composable into a `chart` table. `ShapeBindingRules.BindChart` validates it, `ComposableSqlPlanner.Chart` reduces the relation to two columns (a label and one metric), and the terminal query caps the result at `maxChartPoints`. The client hands those two columns to Chart.js through the lazily loaded `ir-chart.js` bundle, and renders a "View chart data" table of the same numbers. `src/browser-server` mirrors every step for the live demo.

What this gives a user today:

- Four types: bar, line, area, pie.
- One label column and one metric (row count, an aggregate of a column, or each row's number).
- No series, so "Amount by Month, split by Region" is impossible.
- No date bucketing. A timestamp label groups by exact instant; a monthly chart needs a computed column with `DATE_TRUNC` first, and `DATE_TRUNC` knows only DAY, MONTH and YEAR.
- A plain form dialog. The type is a dropdown, irrelevant fields are hidden by a CSS class, and the result is visible only after Apply.

## Goals

1. An **event calendar** view: each row placed on its date, with month, week and list layouts.
2. **Date bucketing** of chart labels by day, week, month, quarter or year.
3. **Multi-series charts**: a series column, or several metrics, drawn as grouped, stacked or multi-line series.
4. **Scatter and bubble** charts over two or three numeric measures.
5. **KPI tiles**: a row of headline numbers.
6. A **visualization builder**: a gallery of types, field slots that adapt to the chosen type, and a live preview before Apply.

## Non-goals

- A general charting DSL or user-supplied Chart.js options. Report documents stay data, and every option is a closed vocabulary.
- Calendar editing (drag to reschedule, create by clicking a day). The calendar reads; changes go through the definition's edit and create links.
- Maps, Gantt timelines and heatmaps. The structure below leaves room for them, and the gallery can grow.
- Changing how Group By and Pivot are authored. They keep their dialogs.

## Decisions at a glance

| Question | Proposal |
|---|---|
| Where do the new chart types live? | In the existing `chart` composable, generalized. Scatter, bubble and KPI are chart types. |
| Where does the calendar live? | A new `calendar` composable in the shape slot, its own `calendar` table, its own toolbar button and view mode. |
| How does the calendar get only the visible month? | A new request-level `range`, beside `page`, sent by the client and never saved. |
| How do old saved charts keep working? | The legacy `value` and `fn` fields stay valid and mean one metric. The editor writes the new `values` list. |
| What happens when a calendar range holds too many rows? | The server returns the first `maxCalendarEvents` by start time with a truncation flag; the view says how many were left out. Charts keep their existing hard error. |
| How does the live preview reach data? | It runs the draft document as an ordinary query, debounced and abortable, and never adopts the returned document. |
| How are features gated? | `chart` keeps gating all chart types. A new `calendar` feature gates the calendar. |

## 1. The visualization builder

### Layout

The Chart and Calendar toolbar buttons open the same dialog. It has three regions:

```text
+-------------------------------------------------------------------------+
| Visualize                                                           [x] |
+-------------------+-----------------------------------------------------+
| TYPE              | FIELDS                                              |
|  [Bar] [Column]   |  X axis (label)   [ Order Date        v]            |
|  [Line] [Area]    |    Group by       [ Month             v]            |
|  [Pie] [Donut]    |  Values           [ Sum v] of [ Amount   v]  [-]    |
|  [Scatter]        |                   [ + Add value ]                   |
|  [Bubble]         |  Split by         [ Region            v]            |
|  [KPI tiles]      |  Stacking         ( ) None (o) Stacked ( ) 100 %    |
|  -------------    |  > More options (sort, orientation, axis titles)    |
|  [Calendar]       +-----------------------------------------------------+
|                   | PREVIEW                                  12 points  |
|                   |   [ live miniature of the chart, or an inline       |
|                   |     error tied to the field that caused it ]        |
+-------------------+-----------------------------------------------------+
|                                                   [Cancel]  [Apply]     |
+-------------------------------------------------------------------------+
```

- **Gallery.** Each type is a toggle button with an inline SVG icon and a text label, in a `role="radiogroup"` so arrow keys move between them. Types the report cannot use are absent: the calendar when the `calendar` feature is off or no column is a date; scatter and bubble when fewer than two numeric columns exist; KPI only needs one metric, so it is always offered with `chart`. Pie and donut are one composable type with a `hole` flag, shown as two tiles because users look for both.
- **Field slots.** Each type declares its slots (section 2's table). Switching type keeps every slot value the new type also has, so moving from Bar to Line keeps the label, values and series. Values that the new type cannot use are held in the draft and restored if the user switches back before Apply.
- **More options.** Sort, orientation, axis titles and bucket-specific options sit in a `<details>` disclosure, closed by default, so the common case is three fields.
- **Preview.** Described in the next section.
- **Narrow screens.** Below 40rem the gallery becomes a horizontal scrolling strip above the fields, and the preview moves below them.

The dialog keeps the existing `openDialog` frame, its focus trap and its Apply contract (`onApply` returns the `w.apply` promise, and a thrown error stays in the dialog).

### Live preview

The preview runs the draft as a real query, so it shows exactly what Apply will show, including server validation.

1. When a slot changes and every required slot is filled, the dialog builds the draft document: a copy of `w.doc` with the visualization table replaced and made active.
2. After 400 ms without further changes it sends that document through the same query route the element uses, with its own `AbortController`. A newer draft aborts the older request.
3. The response renders into the preview region with the same renderer as the full view, at a reduced size, with tooltips and the data table switched off.
4. The returned document is discarded. The element's working document, its pending-edit queue and its "one query at a time" rule are untouched, because the preview has its own request path that never calls `adopt`.
5. A coded failure is shown in the preview region. When the failure's document path points into the composable (for example `tables.chart.composables[0].values[1].col`), the matching slot is marked `aria-invalid` and the message is linked to it with `aria-describedby`.

Each preview is a database query. To keep that load visible and controllable:

- Previews only run while the dialog is open, at most one at a time, and never for an incomplete draft.
- A new `<interactive-report>` attribute, `preview="manual"`, replaces automatic previews with a **Preview** button. The default is `auto`.
- A definition setting, `visualizationPreview: false`, turns previews off for a report whose query is expensive. The schema payload carries it so the client hides the region.

### Toolbar

The toolbar keeps its view buttons and gains one: Grid, Group By, Pivot, Chart, **Calendar**. The Chart button's icon stays a bar chart; its tooltip reads "Chart" as now. Both Chart and Calendar open the builder with their own family preselected. Choosing Calendar in a dialog opened from Chart writes the calendar table instead and activates it, so a chart and a calendar can both be configured in one saved report and the user can move between them without losing either.

## 2. The generalized chart composable

### Shape

Today:

```json
{ "kind": "chart", "type": "bar", "label": "REGION", "value": "AMOUNT", "fn": "sum",
  "orientation": "vertical", "sort": { "by": "label", "dir": "asc" } }
```

Proposed, with every new field optional:

```json
{
  "kind": "chart",
  "type": "bar",
  "label": "ORDER_DATE",
  "bucket": "month",
  "weekStart": "monday",
  "series": "REGION",
  "values": [ { "id": "ir4", "col": "AMOUNT", "fn": "sum" } ],
  "stack": "stacked",
  "hole": false,
  "orientation": "vertical",
  "sort": { "by": "label", "dir": "asc" },
  "labelAxisTitle": "Month",
  "valueAxisTitle": "Revenue",
  "targets": { "ir4": 250000 }
}
```

`values` reuses `MetricRule` (`id`, `col`, `fn`) with one change: `fn` becomes optional, and its absence means "each row's value, no aggregation", which is what the chart's missing `fn` means today. Ids come from `assignShapeMetricIds`, so per-metric labels and formats attach to a metric and survive edits, exactly as they do for Group By and Pivot.

### Fields by type

| Type | `label` | `series` | `values` | Other fields |
|---|---|---|---|---|
| `bar`, `line`, `area` | required | optional | 1 to 8; more than one excludes `series` | `bucket`, `stack` (bar, area), `orientation` (bar), `sort`, axis titles |
| `pie` | required | no | exactly 1 | `bucket`, `hole`, `sort` |
| `scatter` | optional point key | optional colour | exactly 2: x, y | axis titles |
| `bubble` | optional point key | optional colour | exactly 3: x, y, size | axis titles |
| `kpi` | no | no | 1 to 8 | `targets` |

Rules the binder enforces, each with a document-path error:

- Every value must produce a number, under the existing `AggregateCatalog.IsChartCompatible` rule.
- In a chart with a `label`, values either all aggregate or none do. With no aggregation the chart plots one point per row, as "Each Row" does now.
- Scatter and bubble with a `label` and aggregated values plot one point per label (for example, one point per customer: total orders against average order value). Without a `label`, values must not aggregate, and each row is a point.
- `kpi` values must all aggregate, since a tile summarizes the whole filtered result.
- `bucket` requires a `date` label. `weekStart` is only valid with `bucket: "week"`.
- `stack` is `none` (default), `stacked` or `percent`.

### Compatibility

Saved documents use `value` and `fn`, and some are configured document files on disk. The engine keeps accepting them:

- `value`/`fn` with no `values` means one metric. The binder gives it the same synthetic output names it has today (`__count`, `v0`, or the value column for each-row), so existing per-view labels and formats stay attached.
- A composable may not carry both forms; that is a validation error at its path.
- The engine does not rewrite stored documents. The builder writes `values` whenever it saves, so a document moves to the new form the first time someone edits its chart.

### Output contract

The shape's result columns stay in a fixed, documented order so the client, downloads and GraphQL can read them without the composable:

| Form | Result columns |
|---|---|
| One metric (today) | label, metric |
| Several metrics | label, then one column per metric id |
| Series column | label, series, metric (long form; the client pivots it into datasets) |
| Scatter, bubble | optional label, optional series, x, y, optional size |
| KPI | one row, one column per metric id |

`maxChartPoints` counts result rows, so a series chart's limit applies to label × series pairs. A new definition setting, `maxChartSeries` (default 12, ceiling 50), caps distinct series values; exceeding it fails with the same kind of message the point limit gives ("filter further or choose a series column with fewer values").

### Rendering

`src/client/chart/render.js` grows from one dataset to many and registers `ScatterController` and `BubbleController`. Colours come from `--ir-chart-1` through `--ir-chart-8`, extended by the existing `sliceColors` tiers beyond eight. A legend appears whenever there is more than one dataset. KPI tiles are plain DOM, not Chart.js, so they render without loading the chart bundle.

The "View chart data" table follows the result: a wide table for several metrics, a label × series matrix for a series chart, and x, y and size columns for scatter and bubble.

## 3. Date bucketing

`bucket` truncates a date label before grouping: `day`, `week`, `month`, `quarter` or `year`. The truncation reuses the expression engine's `EmitDateTrunc`, which gains `WEEK` and `QUARTER` for all four dialects and the browser-server. `DATE_TRUNC` in the expression language gains the same two units, so computed columns benefit too.

- **Week start** is `monday` (default, ISO 8601) or `sunday`. It is stored in the document, not taken from the browser, so a saved report groups identically for every viewer.
- **Time zone.** Dates already travel as session-local wall-clock text, and the definition's `timeZone` pins the session on engines that have one. Bucketing happens in SQL in that same session, so a bucket boundary matches what the grid shows.
- **Labels.** The server returns the bucket's first instant as a date. The client formats it by unit and locale: "Mar 2026", "Q1 2026", "Week of 2 Mar 2026", "2026".
- **Gaps.** A bucketed line or bar chart with an empty month misleads by joining its neighbours. The client fills missing buckets between the first and last returned bucket: with zero for `count`, `count_distinct` and `sum`, and with a gap (null) for `avg`, `median`, `min` and `max`. Filling never exceeds `maxChartPoints`.
- **Sort.** A bucketed label sorts chronologically by default. Sorting by value stays available.

## 4. Multi-series charts

Two ways to get several series, never both at once:

- **Several metrics** (`values` has 2 to 8 entries): "Sum of Revenue and Sum of Cost by Month". Planned like Group By with one dimension.
- **A series column** (`series`): "Sum of Revenue by Month, split by Region". Planned as a group by label and series. The terminal query orders by label then series so the client can pivot in one pass, and a series with no row at some label gets a gap or a zero under the same rule as bucket gaps.

`stack: "stacked"` stacks bars or areas; `stack: "percent"` normalizes each label to 100 %. Line charts ignore `stack`.

## 5. Scatter and bubble

Scatter plots two measures against each other; bubble adds a third as point area. Both use numeric linear axes on x and y. The optional `label` names each point in its tooltip and, when values aggregate, is the grouping key. The optional `series` colours points by category, with a legend. The point limit applies as usual.

## 6. KPI tiles

A `kpi` chart returns one row of aggregates and renders it as a row of tiles: the metric's label, its formatted value (using the view's per-metric format, so a currency mask applies), and, when `targets` names a number for that metric, a small bar and "82 % of 250,000".

The tiles are a `<dl>` with one `<div>` per term and value, so screen readers hear label then value. Tiles wrap on narrow screens.

Comparison with a previous period is deferred; see the open questions.

## 7. The event calendar

### Composable

```json
{
  "kind": "calendar",
  "start": "ORDER_DATE",
  "end": "SHIP_DATE",
  "title": "CUSTOMER",
  "category": "STATUS",
  "layout": "month",
  "weekStart": "sunday"
}
```

| Field | Meaning |
|---|---|
| `start` | Required `date` column. A row whose start is null is not shown. |
| `end` | Optional `date` column. A row whose end is null or earlier than its start is a single-day entry. |
| `title` | Required column of any type except `other`, shown on the entry. |
| `category` | Optional `text`, `number` or `bool` column. Each distinct value gets a palette colour and a legend entry; colours are stable within a range. |
| `layout` | Default layout: `month` (default), `week` or `list`. The user can switch; the choice is saved with the report. |
| `weekStart` | `monday` or `sunday`. Absent means the viewer's locale decides, through `Intl.Locale` week info where available, falling back to Monday. Unlike bucketing, this only changes the drawing, never the data. |

The composable takes the shape slot of its table, so the operation order in [Architecture](../ARCHITECTURE.md#operation-order) reads "shape (group, pivot, chart or calendar)". Filters, computed columns and search of the calendar table apply before the range, so a user can narrow the calendar with the same chips they use on the grid.

### The request range

A calendar shows a window of dates, not a page of rows. The request gains a top-level field beside `page`:

```json
{ "activeTable": "calendar", "range": { "from": "2026-11-29", "to": "2027-01-03" }, "tables": { } }
```

- `from` is inclusive and `to` exclusive, both `YYYY-MM-DD` in the session's wall-clock time. The client sends the whole visible grid, including the leading and trailing days of neighbouring months.
- The server adds `start < :to AND COALESCE(end, start) >= :from`, as bound parameters, after the table's own filters and the search. A multi-day entry that began last month still appears.
- `range` is request state like `page`: it is not saved, and a saved calendar opens on the current period. When a calendar request omits it, the server uses the month containing `NOW()` in the definition's time zone, so GraphQL and programmatic callers get a sensible window.
- `range` is ignored, and rejected if present, when the active table's shape is not a calendar.
- The span from `from` to `to` may not exceed 400 days, to keep the list layout bounded.

### Limits

A new definition setting, `maxCalendarEvents` (default 2000, ceiling 10000), bounds the rows of one range. Unlike a chart, the user cannot aggregate a calendar into fewer rows, so exceeding the limit does not fail. The server orders by start then title, returns the first `maxCalendarEvents` rows, and reports `range: { truncated: true, total: n }` in the result. The view shows "Showing 2,000 of 2,413 entries. Filter to see the rest." above the grid.

### Projection

The shape projects `start`, `end`, `title` and `category`, plus the columns the definition's `editLink` template names, as hidden row data the same way the grid does today. Nothing else leaves the database.

### Layouts

- **Month.** Seven columns and five or six weeks. Each day shows up to three entries, then a "+4 more" button that opens a popover listing the rest. Multi-day entries draw as bars across the days they cover, splitting at week boundaries. Today is outlined.
- **Week.** Seven columns. Entries whose start has a time of day are placed in an hour grid; date-only and multi-day entries sit in an all-day band at the top. Overlapping timed entries share the column width.
- **List.** A chronological list grouped under day headings, for the whole range. This is also the accessible representation, as "View chart data" is for charts.

A header holds Previous, Today and Next buttons, the period title ("December 2026", "29 Nov to 5 Dec 2026"), and a Month / Week / List switch.

### Interaction and accessibility

- The month grid is a `<table>` with `role="grid"`; arrow keys move between days, Home and End move within a week, Page Up and Page Down change month. Each day cell has an accessible name with its full date and entry count.
- When the definition has an `editLink`, an entry is a link (navigate mode) or a button that dispatches `ir-edit` (event mode), exactly as the grid's pencil does. Without one, entries are plain text with a tooltip.
- When the definition has a `createLink`, each day offers it with the date available to the template, as `{date}`. This is the only new template token, and it is optional for hosts.
- A new event, `ir-range-change`, fires after navigation with `{ from, to, layout }`, so a host page can sync a mini-map or URL.
- The JS API gains `report.calendarDate` (get and set the anchor date) and `report.calendarLayout`.

### Rendering and bundle

The calendar is DOM and CSS, with no third-party library. It ships as its own lazily loaded bundle, `ir-calendar.js`, beside `ir-chart.js`, so grid-only pages pay nothing. New theme tokens: `--ir-calendar-today`, `--ir-calendar-outside-month`, `--ir-calendar-entry-radius`; category colours reuse `--ir-chart-1` to `--ir-chart-8`.

### Downloads and GraphQL

- A calendar view downloads as a table of start, end, title and category, over the whole filtered result up to `maxRows`, not just the visible range, as a grid download ignores the page.
- The GraphQL adapter accepts an optional `range` argument with the same meaning and default.

## 8. Cross-cutting work

| Area | Change |
|---|---|
| `ReportState.cs`, `report-document.schema.json` | New chart fields, `calendar` composable, top-level `range`, `MetricRule.Fn` optional in chart values. |
| `ReportDefinition`, configuration validation | `maxChartSeries`, `maxCalendarEvents`, `visualizationPreview`; startup bounds checks. |
| `ReportFeatures` | New `calendar` key; `All` and documentation updated. |
| Normalizer, binder, planner, lowerer | `CanonicalChartShape` extended; new `CanonicalCalendarShape`, `ValidCalendar`, `BoundCalendarRelation`, `ComposableSqlPlanner.Calendar`; range predicate in `ComposableTerminalQueryComposer`. |
| Expression engine | `DATE_TRUNC` gains `WEEK` and `QUARTER`; emitters for SQL Server, PostgreSQL, Oracle (11g and later) and SQLite. |
| `src/browser-server` | The same changes, so the live demo shows every new view. The demo data gains a dated table suitable for the calendar. |
| Client | Builder dialog replaces `chartDialog`; `modeOf` learns `calendar`; toolbar button; `chart-view.js` handles every chart form; new `render/calendar-view.js` and `ir-calendar.js`; `pruneRetiredChartOutputs` handles metric ids. |
| File download | CSV and HTML renderers learn the new result forms and the calendar table. |
| Localization | `en` and `fr-CA` strings for every gallery label, slot, error and calendar control. Month and weekday names come from `Intl`, not the locale files. |
| Documentation | User guide (also the built-in help), Integration API, Embedding, Architecture; new screenshots for the builder, a series chart, KPI tiles and each calendar layout. |

## 9. Testing

Each phase lands with tests at the levels the repository already uses ([Testing](../TESTING.md)):

- **Core unit tests**: binding rules and their error paths for every type; legacy `value`/`fn` documents; metric id stability across type changes; range predicate shape.
- **Live database tests** across the four dialects: `DATE_TRUNC` week and quarter boundaries (including a Sunday and the turn of a year), bucketed groups, series pivots, calendar ranges with multi-day entries and with the truncation path.
- **Browser-server tests**: parity cases mirroring the live tests on SQLite WASM.
- **UI unit tests** (`tests/ui`): builder slot adaptation when switching types, draft preservation, preview debouncing and abort, inline error mapping, gap filling, calendar layout arithmetic (week start, six-week months, multi-day splitting).
- **Playwright end-to-end**: build each visualization through the gallery, navigate the calendar by keyboard, follow an entry's edit link, save and reload a report holding both a chart and a calendar, and an axe check of the builder and each calendar layout.

## 10. Delivery phases

Each phase is independently shippable, keeps the demo in parity, and leaves saved reports loading.

| Phase | Scope | Notes |
|---|---|---|
| 1 | Builder dialog and live preview over today's four types | No protocol change. The UI improvement lands first and becomes the frame for everything after. |
| 2 | Event calendar | The headline feature. Adds `range`, `maxCalendarEvents`, the `calendar` feature and bundle. |
| 3 | Date bucketing | Small, and it makes time-series charts usable. Includes `DATE_TRUNC` week and quarter. |
| 4 | Multi-series and stacking | Introduces `values` and the legacy compatibility path. |
| 5 | Scatter and bubble | Builds on phase 4's metric list. |
| 6 | KPI tiles with targets | Builds on phase 4; no Chart.js. |

## 11. Open questions

1. **KPI comparison.** Targets are constants in the document. A "versus previous period" comparison needs a date column and a second aggregate over a shifted window. Is that wanted in this pass, or later?
2. **Series overflow.** Exceeding `maxChartSeries` fails, like the point limit. The alternative is to keep the top N−1 series by total and fold the rest into "Other", which costs a ranking subquery. Which behaviour do you prefer?
3. **Calendar entry content.** The proposal shows one title column. Should an entry also show a time and a second line (for example, the amount), or is a tooltip enough?
4. **Calendar range persistence.** A saved calendar opens on the current period. Should a saved report be able to pin a date instead, for reports about a fixed event?
5. **Preview default.** Automatic previews are on by default, with an attribute and a definition setting to turn them off. Would you rather default to the manual Preview button?
