# Visualization redesign

Status: specification for implementation, revision 2, 2026-12-09. Nothing here is implemented yet.

This document says what to build. Every item in it is decided. Anything not written here is out of scope, including ideas that seem to follow naturally. The implementation is split into work packages in [work/README.md](work/README.md), and every worker follows [work/RULES.md](work/RULES.md).

A static mockup of the builder, the calendar and the KPI tiles is in [visualization-mockups.html](visualization-mockups.html). Its colours and inline styles are illustration only.

## What changes

1. **Date bucketing.** A chart's date label can be grouped by day, week, month, quarter or year.
2. **Event calendar.** A new view places each row on its date, in month, week and list layouts.
3. **Visualization builder.** One dialog with a gallery of types, fields that adapt to the type, and a preview.
4. **Several metrics or a series column** on bar, line and area charts, with stacking.
5. **Scatter and bubble** charts.
6. **KPI tiles**: a row of headline numbers.
7. **Preact** renders the builder and the calendar, and, in parallel with the feature work, replaces the hand-built DOM of existing components.

## Out of scope

These are excluded on purpose. Do not build them, or hooks for them.

- Calendar editing, drag and drop, and creating entries from a day.
- A `{date}` token in `createLink`.
- New public JavaScript properties or methods, and new DOM events, except `source: "preview"` on `ir-before-query` (section 3).
- New theme tokens.
- KPI targets or comparisons.
- Percent stacking.
- Grouping excess series into "Other".
- Saving a pinned calendar date.
- A `range` argument on the GraphQL adapter.
- Maps, Gantt timelines, heatmaps.
- `@preact/signals`, `preact/compat`, JSX, and code splitting.
- Backward compatibility. Report documents saved before this change, configured document files in the old form, and older servers and clients are not supported, and nothing migrates them. Fixtures, samples, tests and docs move to the new form in the same change that introduces it.

## 1. Chart composable

### Fields

The `chart` composable loses `value` and `fn`: its metrics are always in `values`. It keeps `type`, `label`, `orientation`, `sort`, `labelAxisTitle` and `valueAxisTitle`, and has these new fields:

| Field | Values | Meaning |
|---|---|---|
| `type` | adds `scatter`, `bubble`, `kpi` | See the table below. |
| `bucket` | `day`, `week`, `month`, `quarter`, `year` | Truncate a `date` label before grouping. |
| `weekStart` | `monday` (default), `sunday` | Only with `bucket: "week"`. |
| `series` | column name | Split each label into one point per series value. |
| `values` | list of metric rules | Required. Every metric of the chart. |
| `stack` | `none` (default), `stacked` | Bar and area only. |
| `hole` | `true`, `false` (default) | Pie only. Draws a donut. |

### Metrics

Every chart's metrics are in `values`, including a one-metric chart. Each metric's output column is named by its id, so per-view labels, formats and sorts attach to the metric id. Because `assignShapeMetricIds` keeps the id of a metric whose column and function survive an edit, adding a second metric does not detach anything from the first.

### Metric rules in `values`

A chart metric rule is `{ "id": "ir4", "col": "AMOUNT", "fn": "sum" }`, with ids from `assignShapeMetricIds`.

- `col` may be absent only when `fn` is `count`. That counts rows.
- `fn` may be absent on `bar`, `line`, `area` and `pie` with exactly one metric and no `series`, and on `scatter` and `bubble` without a `label`. Each row's value is then plotted, as Each Row does today.
- An unknown `col` is a validation error at its path. It is not ignored, unlike Group By metrics today.
- Group By and Pivot keep requiring both `col` and `fn`. A test proves that a Group By metric without `fn` is still an error.

### Fields by type

| Type | `label` | `series` | `values` | Also allowed |
|---|---|---|---|---|
| `bar` | required | optional | 1 to 8; more than one excludes `series` | `bucket`, `stack`, `orientation`, `sort`, axis titles |
| `line` | required | optional | as bar | `bucket`, `sort`, axis titles |
| `area` | required | optional | as bar | `bucket`, `stack`, `sort`, axis titles |
| `pie` | required | not allowed | exactly 1 | `bucket`, `hole`, `sort` |
| `scatter` | optional | optional | exactly 2 (x, y) | axis titles |
| `bubble` | optional | optional | exactly 3 (x, y, size) | axis titles |
| `kpi` | not allowed | not allowed | 1 to 8, all with `fn` | none |

Binding rules, each reported at the field's document path:

- Every metric produces a number (`AggregateCatalog.IsChartCompatible`).
- On scatter and bubble with a `label`, every metric has `fn`, and each label value is one point. Without a `label`, no metric has `fn`, and each row is one point.
- `series` differs from `label` and is a `text`, `number`, `date` or `bool` column.
- `bucket` requires a `date` label. `weekStart` requires `bucket: "week"`.
- `sort.by: "value"` is allowed only with one metric and no `series`.
- Bubble sizes and stacked values must not be negative. The error matches the existing pie error.

### Result columns

The engine resolves result columns by role, never by position. The compiled chart carries its roles: label, series, and metric output names. Every place that reads chart columns by position changes to read them by role:

- `ComposableTerminalQueryComposer.cs`, `ShapeSorts` (`schema.Columns[0]` and `[1]`)
- `ReportExecutor.cs`, the pie negative-value check (`Columns[1]`)
- `ComposableSqlPlanner.cs`, `ColumnFromInfo`, and every use of the non-null `ValidChart.Label`
- `CsvReportPresentation.cs` (`table.Schema[1]`, `shape.Value`)
- `src/browser-server/presentation.js` (line 60) and `src/browser-server/executor.js`
- `src/client/report/render/chart-view.js`, `chartResultColumns`

Column order in results:

| Chart | Columns |
|---|---|
| One metric | label, metric |
| Several metrics | label, one column per metric id |
| Series | label, series, metric |
| Scatter, bubble | label (if any), series (if any), x, y, size (bubble) |
| KPI | one row, one column per metric id |

### Limits

- `maxChartPoints` counts result rows. With a series, that is label × series pairs. The error says so: "chart would draw 1,240 points (label × series), more than the limit of 1,000; filter further or choose fewer labels or series".
- A new definition setting, `maxChartSeries` (default 12, from 1 to 50), caps distinct series values. Count them from the returned rows, which are already bounded by `maxChartPoints + 1`. Do not run another query. Exceeding it is an error in the same style.

### Rendering

- Series data is grouped by label and series with a `Map`, never by row order, because a table sort can reorder rows.
- Series colours are assigned by sorted series value, so a filter does not reshuffle the legend. Colours come from `--ir-chart-1` to `--ir-chart-8` through the existing `sliceColors`.
- On line charts each series also gets a distinct dash pattern, so colour is not the only cue.
- A legend appears when there is more than one dataset.
- "View chart data" shows a label × metric table, a label × series matrix, or x, y and size columns, to match the chart.
- KPI tiles are built with DOM, not Chart.js. They render as a `<dl>` with one `<div>` per tile holding a `<dt>` label and a `<dd>` formatted value, using the view's per-metric format.

### State copy and schema

`ReportStateResolver.Copy` copies composables field by field, so every new field is added there, with a round-trip test that fails if a field is dropped. `schemas/report-document.schema.json` changes in the same package as each field, because it sets `additionalProperties: false`.

## 2. Date bucketing

### SQL

`bucket` is lowered as an internal computed column beneath the chart's grouping, so the planner groups by it like any other column. It uses a shared internal helper that takes the unit and the week start.

| Dialect | Week starting Monday | Week starting Sunday | Quarter |
|---|---|---|---|
| SQL Server | `DATEADD(day, -((DATEDIFF(day, '19000101', CAST(d AS date)) % 7 + 7) % 7), CAST(d AS date))` | `DATEADD(day, -((DATEDIFF(day, '18991231', CAST(d AS date)) % 7 + 7) % 7), CAST(d AS date))` | `DATEFROMPARTS(YEAR(d), (DATEPART(quarter, d) - 1) * 3 + 1, 1)` |
| Oracle 11g+ | `TRUNC(local_date, 'IW')` | `TRUNC(local_date + 1, 'IW') - 1` | `TRUNC(local_date, 'Q')` |
| PostgreSQL | `date_trunc('week', d)` | `date_trunc('week', d + interval '1 day') - interval '1 day'` | `date_trunc('quarter', d)` |
| SQLite | `date(d, 'weekday 0', '-6 days')` | `date(d, 'weekday 6', '-6 days')` | `date(d, 'start of month', printf('-%d months', (CAST(strftime('%m', d) AS INTEGER) - 1) % 3))` |

SQL Server takes the local date before counting days and normalizes negative remainders for dates before the anchor. On Oracle, `local_date` is `CAST(CAST(d AS TIMESTAMP WITH LOCAL TIME ZONE) AS DATE)` so zoned timestamps use the session calendar.

Oracle chart labels use the session conversion for zoned timestamps in every unit. For plain timestamps and dates the chart uses `CAST(d AS DATE)` to preserve the stored wall clock even on dates skipped by the session zone. PostgreSQL casts the operand to `timestamp` before chart bucketing for the same reason. The result is cast to `date` so a session-local midnight retains its civil day when returned to the client.

Do not use `DATEPART(weekday)` or `DATETRUNC` on SQL Server, or `TRUNC(d, 'DAY')` or `'D'` on Oracle: they depend on session settings or newer versions. Day, month and year use the existing `DATE_TRUNC` emitters. The live tests are the authority on these formulas: if one disagrees with a test case on a real database, fix the formula and record the change here.

The expression language's `DATE_TRUNC` gains `'WEEK'` (always Monday, documented) and `'QUARTER'`, using the same helper. In `src/browser-server/expressions/emitter.js`, `DATE_TRUNC` must throw on an unknown unit, as Core does, instead of treating it as `day`.

### Time zones

Bucketing uses the same value the grid shows:

- Columns with no zone (`date`, `datetime`, `timestamp`): the stored wall-clock value.
- SQL Server `datetimeoffset`: the value's own offset, which is what `YEAR()` and `MONTH()` already use.
- PostgreSQL `timestamptz` and Oracle `TIMESTAMP WITH TIME ZONE`: the session zone, set from the definition's `timeZone` where given.

Live tests pin each of these, with a Sunday, a quarter boundary and the turn of a year.

### Labels, gaps and sort

- The server returns each bucket's first day as a date. The client formats it by unit and locale with `Intl.DateTimeFormat`: "Mar 2026", "Q1 2026", "Week of 2 Mar 2026", "2026".
- A bucketed chart sorts by label, ascending, unless the user chose otherwise.
- When sorted by label, the client fills missing buckets between the first and last returned bucket: zero for `count`, `count_distinct` and `sum`, and a gap (null) for `avg`, `median`, `min` and `max`. Bucket sequences are generated from year, month and day integers, never by adding milliseconds to a local `Date`, so daylight-saving changes cannot skip or repeat a day. If filling would exceed `maxChartPoints`, the client does not fill and shows a short note under the chart.

## 3. Visualization builder

### Dialog

The Chart and Calendar toolbar buttons open one dialog, titled "Visualize", built in Preact inside the existing `openDialog` frame. It has three regions: a type gallery, the fields for the chosen type, and a preview.

- **Gallery.** The types are Bar, Column, Line, Area, Pie, Donut, Scatter, Bubble, KPI tiles, and, after a separator, Calendar. Bar and Column are `bar` with horizontal and vertical orientation. Pie and Donut are `pie` without and with `hole`. Each is an element with `role="radio"` and `aria-checked` inside a `role="radiogroup"` with roving tabindex, holding an inline SVG icon and a text label. Calendar is absent when the `calendar` feature is off or no column is a `date`. Scatter and Bubble are absent when fewer than two numeric columns exist.
- **Fields.** Each type shows only its fields from section 1, or the calendar fields from section 4. Switching type keeps every field value the new type also has. Values the new type cannot use are kept in the draft and restored if the user switches back before Apply. Sort, orientation and axis titles sit in a `<details>` element labelled "More options", closed by default.
- **Apply** behaves like today's dialogs: `onApply` returns the `w.apply` promise, and a thrown error stays in the dialog.

### Preview

- When every required field is filled, the dialog builds a draft document: a copy of `w.doc` with the visualization table replaced and made active. For a new view, the draft uses the same table id that `createView` will allocate on Apply.
- After 400 ms without changes it runs the draft as a normal query, with its own `AbortController`. A newer draft aborts the older request. It dispatches `ir-before-query` with `detail.source` set to `"preview"`, and honours cancellation and document rewrites exactly as `performQuery` does.
- The result renders in the preview region at reduced size, with tooltips and the data table off. The returned document is discarded and never adopted.
- The preview region has `aria-busy` while loading and a polite live summary: "48 points" or the error.
- A validation failure is shown in the preview region. Its paths (the failure's `Validation` map, keyed by document path) are matched to fields: a field whose path appears gets `aria-invalid="true"` and `aria-describedby` pointing at the message. `core/api.js` is extended to keep that map on the error it throws.
- A new definition setting, `visualizationPreview`, is `"auto"` (default) or `"manual"`. With `"manual"` the preview region shows a Preview button instead of updating by itself. The setting travels in the schema payload from both servers.

## 4. Event calendar

### Composable

The calendar is a **local presentation composable**, like `select` or `sort`, not a shape. It does not change the table's relation. Filters, computed columns, labels, formats and the toolbar search apply to the full set of columns before it, and edit links keep working.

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

| Field | Rule |
|---|---|
| `start` | Required. A `date` column that is filterable and sortable under the definition's column policy. |
| `end` | Optional. A `date` column that is filterable. A null end, or an end earlier than its start, makes a single-day entry. |
| `title` | Required. Any column except kind `other`. |
| `category` | Optional. A `text`, `number` or `bool` column. |
| `layout` | `month` (default), `week` or `list`. The layout the view opens in. |
| `weekStart` | Optional, `monday` or `sunday`. Only changes how the grid is drawn. When absent, the client uses `Intl.Locale` week info where the browser has it, otherwise Sunday for the regions US, CA, MX, BR, JP, KR, TW, HK, PH, IL, SA, IN and ZA, and Monday elsewhere. |

The calendar lives in its own table, created from the same base as other views, with `from` set to that base. A calendar table:

- has no shape composable;
- may also carry `compute`, `filter`, `labels` and `formats` composables;
- may not carry `select`, `sort`, `break`, `aggregate` or `highlight` composables. Each is a validation error at its path.

The client's `modeOf` returns `"calendar"` for a table whose own composables include a calendar, and grid-mode detection excludes such tables. The client's view-creation code learns to create a calendar table without a shape.

### Query

- **Projection:** start, end, title and category, plus the edit-link template columns through the existing path for tables without a shape.
- **Order:** start ascending, then title ascending.
- **Rows with a null start** are excluded.
- **Cap:** a new definition setting, `maxCalendarEvents` (default 2000, from 1 to 10000). The query fetches one row more than the cap. If there are more rows, the server returns the first `maxCalendarEvents` and the usual `totalRows`, and does not fail. The client detects truncation as `totalRows > rows.length`.
- The existing chart-terminal flag in `ComposableTerminalQueryComposer` and `ReportExecutor` becomes an unpaged terminal with a cap and an overflow policy: `fail` for charts, `truncate` for calendars.

### The `range` request field

The request gains a top-level field beside `page`:

```json
{ "activeTable": "calendar", "range": { "from": "2026-11-29", "to": "2027-01-03" }, "tables": { } }
```

- `from` and `to` are civil dates, `YYYY-MM-DD`, with no time zone. `from` is inclusive and `to` exclusive. `from` must be earlier than `to`, and the span may not exceed 400 days.
- The client always sends the visible period, computed from the browser's local date. The month layout covers the whole weeks that contain the month.
- The server adds this predicate after the table's filters and the search:

  ```sql
  start < :to
  AND CASE WHEN end IS NULL OR end < start THEN start ELSE end END >= :from
  ```

  `start` is left unwrapped on the left of the first comparison, so an index on it can be used. Both parameters are bound as typed dates through the same path the expression language uses for date literals, never as text.
- With no `end` column the predicate is `start < :to AND start >= :from`.
- When `range` is absent, no range predicate is added. The cap still applies.
- When the active table is not a calendar, `range` is ignored and not echoed in the returned document.
- `range` is never stored. The server removes it when saving or updating a saved report and when synchronizing a configured document file.
- Downloads never apply a range. A calendar downloads as a table of start, end, title and category over the whole filtered result, up to `maxRows`.
- The list-of-values route ignores `range`, so a category filter offers all values.
- The `calendar` feature token hides the Calendar button and gallery entry. Like every feature token except `download` and `savedReports`, it is not enforced by the server.

### Layouts

- **Month.** A `<table role="grid">` of seven columns over the weeks that contain the month. Each day shows up to three entries, then a "+N more" button that opens a popover listing the rest. A multi-day entry draws as a bar across the days it covers, split at week boundaries. Today's date is marked.
- **Week.** Seven columns. Entries whose start has a time of day sit in an hour grid. Date-only and multi-day entries sit in an all-day band at the top. Overlapping timed entries share the column width.
- **List.** Entries grouped under day headings for the whole range. This is also the accessible alternative to the grids.

A header holds Previous, Today and Next buttons, the period title, and a Month, Week and List switch. A footer shows the entry count. When the result is truncated, a notice above the grid reads "Showing 2,000 of 2,413 entries. Filter to see the rest.", and days after the last returned start are marked "Not loaded" rather than shown empty.

### Appearance and safety

- Every entry, including multi-day bars, uses a coloured left edge on a light tint of its category colour, with the normal text colour. White text on palette colours is not used, because it fails contrast.
- A category value maps only to a palette index, by its position among the sorted distinct category values in the result. It never becomes a class name, a CSS variable or style text.
- A legend lists each category's colour and its text, so colour is never the only cue.
- Titles render as text nodes.
- An entry with an edit link uses the grid's existing edit-link substitution and its navigate and event modes (`render/edit-link.js`). An entry without one is plain text with a `title` attribute holding the title and its dates.

### Keyboard and focus

- Arrow keys move between days, and Home and End move to the start and end of the week. Page Up and Page Down move to the previous and next period.
- Enter on a day moves focus into that day's entries and its "+N more" button, where Tab and Shift+Tab move between them. Escape returns focus to the day.
- After navigation the view refetches, and focus returns to the same day number in the new period, clamped to its last day. A polite live region announces the new period, and "Loading" while the request runs.

### Configuration

The calendar's fields (start, end, title, category, layout, week start) are a Preact component, `CalendarFields`. Until the builder exists it is shown by a small calendar dialog. Once the builder exists, the builder shows the same component when Calendar is selected in the gallery, and the separate dialog is removed.

## 5. Preact

### Decision

The builder and the calendar are written with Preact 10 (`preact` and `preact/hooks`), using `h()` calls, not JSX, so the node unit tests can keep importing `src/client` directly. Preact is bundled privately into `ir.js` and `ir-admin.js`. `ir-chart.js` must never contain it, and a build test checks that. There is no code splitting and no new bundle; the calendar is part of `ir.js`.

Existing components move to Preact in parallel with the feature work, starting once the Preact foundation has landed, in the order the work plan gives. A migration may change the markup, classes and unit tests of the component it migrates. It keeps behaviour, roles, accessible names and keyboard behaviour, so the end-to-end tests, which find elements by role and name, pass without edits. A changed `part` attribute is documented in [Embedding](../EMBEDDING.md) in the same change.

### Mounting

`src/client/core/preact-mount.js` is the only module that calls Preact's `render`. It exports exactly four things:

- `mount(w, container, vnode)` refuses to render unless `container.getRootNode()` is a `ShadowRoot`, wraps the tree in an error boundary (`useErrorBoundary`) that reports the error through `w.showError` and renders nothing, records the root against `w`, and returns an `unmount()` function.
- `unmountWithin(w, node)` unmounts every root of `w` whose container is inside `node`. `core/dialog.js` calls it when a dialog closes.
- `unmountAll(w)` unmounts every root of `w`. Widget disposal in `core/widget.js` calls it.
- `Icon({ name })` renders an icon from the static catalog in `core/dom.js`.

### Host-page isolation

| Concern | Rule |
|---|---|
| Globals | Ship no `preact/debug` or `preact/devtools`. A test fails if any new property appears on `window`, compared with `Object.getOwnPropertyNames(window)` before `ir.js` loads. |
| Private properties | Preact keeps private properties on the DOM nodes it manages and on the native events that pass through them. They are inside our shadow root and are harmless. Code must not read them. |
| Other frameworks on the page | No `preact/compat`, no peer dependency. A host's React, Angular or other Preact copy cannot see ours. |
| Events | Listeners go on elements, not on the document. Use `onInput` for text fields, because `onChange` is the native commit event in Preact, unlike React. |
| Styles | No CSS is injected. Styles stay in the adopted shadow-root stylesheet. Dynamic style values are set through object `style` props, never style strings. |
| Injection | `dangerouslySetInnerHTML` and `innerHTML` are banned in every module that imports `preact`, by a test that scans the source. The one exception is the `Icon` component in `core/preact-mount.js`, which renders the static icon catalog from `core/dom.js`. Links go through the existing URL helper used by the grid. |
| Failures | A render error is caught by the mount's error boundary and reported, never left as an empty dialog. |
| Zone.js (Angular hosts) | Measured by the fixture below, not prevented. |

### Gates

These tests are added before any Preact component ships, and must keep passing:

1. A Playwright fixture page that loads React, a second copy of Preact (both before and after `ir.js`), and `zone.js`. It renders a report, opens the builder, uses the calendar, and checks that the host's React and Preact components still update and that the zone's task count stays within a recorded bound.
2. Spies on `window.addEventListener` and `document.addEventListener`. Using the builder and calendar adds no listeners beyond the pre-Preact baseline.
3. A `MutationObserver` on the document records no added nodes or attributes outside the report's shadow root.
4. `document.head` and `document.adoptedStyleSheets` are unchanged.
5. The own property names of `window` are unchanged.
6. The bundle test reports the gzip size of `dist/ir.js` so reviewers can track the cost of new features.

## 6. Cross-cutting

| Area | Change |
|---|---|
| Model and schema | Chart `value` and `fn` removed in favour of `values`; new chart fields; `calendar` composable; `range` request field; `ReportStateResolver.Copy`; `StateStructureValidator` limits for new strings and lists; `schemas/report-document.schema.json`. |
| Definition | `maxChartSeries`, `maxCalendarEvents`, `visualizationPreview`, with startup bounds checks and the schema payload in both servers. |
| Features | `calendar` token in `ReportFeatures` and its documentation. |
| Browser-server | Every engine change mirrored, with the same messages. |
| Saved reports | Strip `range` on save, update and configured-file synchronization. |
| Downloads | CSV and HTML for the new chart result forms and the calendar. |
| Build | `preact` dependency; size and content checks; the demo build copies nothing new. |
| Docs | User guide (also the built-in help), Integration API, Embedding, Architecture operation order, and new screenshots. |

## 7. Testing

The repository's suites ([Testing](../TESTING.md)) are extended at each level:

- **Core**: binding errors for every rule above; a metric's per-view label and format stay attached when a second metric is added; round-trip of every new field through `ReportStateResolver`; group and pivot still reject a metric without `fn`; calendar composable restrictions.
- **ASP.NET Core**: a `range` posted with a save is not stored; a calendar download ignores the range; the new definition settings are validated at startup.
- **Live databases**: week (both starts) and quarter boundaries, including a Sunday and the turn of a year; `datetimeoffset` and `timestamptz` buckets and range edges; a calendar row whose end is before its start at the range edge; series pivots; truncation.
- **Browser-server**: the same cases on SQLite, and `DATE_TRUNC` with an unknown unit fails.
- **UI unit**: builder field adaptation and draft keeping; preview debounce, abort, `ir-before-query` with `source: "preview"`, and error-path mapping; gap filling across a daylight-saving change; series grouping with a table sort applied; calendar week-start fallback, week arithmetic and multi-day splitting.
- **End to end**: build each visualization through the gallery; navigate the calendar by keyboard; follow an entry's edit link; save and reload a report with both a chart and a calendar; the isolation gates of section 5.

## 8. Order of work

1. The event calendar, engine and view, with its own small dialog. This is the first Preact code.
2. Date bucketing in the engine.
3. The chart's metrics move to `values`, in the engine, the client, the tests and the samples at once.
4. Bucketing in today's chart dialog.
5. The builder, which takes over the chart dialog and the calendar fields.
6. Several metrics, series and stacking.
7. Scatter and bubble, then KPI tiles.

Migration of existing components to Preact runs alongside items 2 to 7.

The work plan splits these into packages and says which can run at the same time.

## 9. Decisions on the earlier open questions

| Question | Decision |
|---|---|
| KPI comparison | None. Tiles show values only. |
| Series overflow | Validation error. |
| Calendar entry content | Title only, with the title and dates in a tooltip. Week layout shows the start time before timed entries. |
| Pinned calendar date | Not supported. A saved calendar opens on the current period. |
| Preview default | `visualizationPreview: "auto"`, settable to `"manual"` per report. |
| Preact scope | Builder and calendar, and existing components in parallel with the feature work. |
