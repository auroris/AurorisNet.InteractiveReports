# Report parameters: specification

A report parameter is a value the reader chooses, such as a reporting period or a service, that the server binds into the definition's base SQL. Filters cannot do this job: they apply to the rows the base SQL returns, so they cannot reach a value the SQL needs inside itself, such as the boundaries of a backlog computed from dated history. Today only [context parameters](../API.md#context-parameters) bind into the base SQL, and a report document cannot set them.

Work packages: [WP-16 engine](work/WP-16-parameters-engine.md), [WP-17 parameter bar](work/WP-17-parameter-bar.md), [WP-18 shared parameters and download-only](work/WP-18-shared-parameters.md). Workers also receive [RULES.md](work/RULES.md).

## What changes

1. **Definition `parameters`**: the values a reader may choose, with their types, labels, defaults and choices.
2. **Definition `timeZone`**: the existing optional definition field. It is the zone in which dates are read; without it, the server's local zone. It also sets the database session's zone on Oracle and PostgreSQL. The value must be an IANA zone id or `UTC`; Windows zone ids are refused.
3. **Document `parameters` and `asOf`**: the chosen values, and the cutoff that every query and download of one refresh shares.
4. **A parameter bar** in the element, with **Apply**, **Reset** and period presets.
5. **`parameter-source`**: an element that follows another element's parameters and cutoff.
6. **`download-only`**: an element that is a single CSV download button.

## Out of scope

Do not build these, or hooks for them.

- Choices that come from SQL. A host that builds definitions per request can fill `choices` itself.
- Multi-select parameters, number ranges, cascading parameters, or parameters that depend on other parameters.
- Presets other than the three below, or configurable presets.
- Parameter values read from the page URL.
- Extra header or metadata rows in CSV or HTML downloads.
- A pinned total row, or value labels for codes. Write those in the base SQL.
- Parameters in the GraphQL adapter. It runs saved reports with their saved parameter values.
- Chips for parameters.
- Backward compatibility. Documents, configured document files and saved reports from before this change are not supported.

## 1. Definition

```json
"timeZone": "America/Edmonton",
"parameters": {
  "period":  { "type": "period", "label": "Period", "required": true, "default": "thisMonth" },
  "service": { "type": "text", "label": "Service",
               "choices": [ { "value": "DOA", "label": "Delegation of Authority" },
                            { "value": "MDG", "label": "MDG access" } ] },
  "unit":    { "type": "text", "label": "Unit" },
  "minDays": { "type": "number", "label": "Minimum days" },
  "onDate":  { "type": "date", "label": "On", "default": "today" }
}
```

The keys of `parameters` are the parameter names, in the order the bar shows them.

| Field | Values | Meaning |
|---|---|---|
| `type` | `text`, `number`, `date`, `period` | Required. |
| `label` | text, 1 to 100 characters | Required. The field's label in the bar. |
| `required` | `true`, `false` (default) | A required parameter must have a value in every query. |
| `default` | `text`: a string. `number`: a number. `date`: `today` or `yyyy-MM-dd`. `period`: `thisMonth`, `lastMonth` or `lastQuarter` | The value when the document has none. |
| `choices` | `text` only: 1 to 200 entries of `{ "value", "label" }` | The value must be one of them. Values are unique, 1 to 200 characters. |

`timeZone` is an IANA zone id, such as `America/Edmonton`. Without it the server's local zone applies.

### Startup validation

The definition store rejects, at startup and in the existing message style:

- a name that does not match `^[A-Za-z][A-Za-z0-9_]{0,29}$`;
- more than 20 parameters;
- two names equal without regard to case, after expanding each period (section 2), or equal to a context parameter name, or to `asOf` or `asOfSeconds`;
- an unknown `type` or `default` token, a `default` of the wrong type, a `default` not among `choices`, or `choices` on a type other than `text`;
- a `timeZone` that is not an IANA zone id or `UTC`. Windows zone ids are refused. `timeZone` is the existing definition field, and it also sets the database session's zone on Oracle and PostgreSQL.

## 2. Binding

Placeholders use the provider's own syntax, exactly as [context parameters](../API.md#context-parameters) do, such as `@name` on SQL Server and SQLite and `:name` on Oracle.

| Type | Names bound | Value |
|---|---|---|
| `text` | `name` | The trimmed string, or `NULL` when empty |
| `number` | `name` | A decimal, or `NULL` |
| `date` | `name` | The date at midnight, with no zone, or `NULL` |
| `period` | `nameFrom`, `nameTo` | The chosen dates, as `date` binds them |
| | `nameStart` | The UTC instant of `nameFrom`'s midnight in the report's zone |
| | `nameEnd` | The earlier of the UTC instant of the midnight after `nameTo` in the report's zone, and `asOf` |
| | `nameStartSeconds` | `nameStart` as whole seconds since 1970-01-01 UTC, an `Int64`, or `NULL` |
| | `nameEndSeconds` | `nameEnd` as whole seconds since 1970-01-01 UTC, an `Int64`, or `NULL` |
| | `nameEndMs` | `nameEnd` as whole milliseconds since 1970-01-01 UTC, an `Int64`, or `NULL` |
| (every report with `parameters`) | `asOf` | The cutoff, a UTC instant |
| | `asOfSeconds` | `asOf` as whole seconds since 1970-01-01 UTC, an `Int64` |

`nameEnd` is exclusive. Use `>= @periodStart AND < @periodEnd`. When a midnight does not exist in the zone, the instant is the first valid time after it, found by advancing 30 minutes at a time.

The seconds names let SQL that runs on more than one database do arithmetic on the bounds, such as `(@asOfSeconds - @periodStartSeconds) / 3600` for hours, because no date difference function is common to SQL Server and SQLite. Each is computed from the bound instant, rounded down to the whole second: `DateTimeOffset.ToUnixTimeSeconds()` in C# and `Math.floor(Date.parse(instant) / 1000)` in the browser server give the same number.

UTC instants bind as the engine binds other date-time values on each provider. On SQLite, an instant binds as Microsoft.Data.Sqlite's `DateTime` text in UTC, `yyyy-MM-dd HH:mm:ss[.fffffff]` with trailing zeros trimmed. A test on each of the four databases compares a bound instant with a stored column.

**Bind only the names the base SQL references.** Find them with `SqlCodeScanner.CodeSpans`, so names inside string literals and comments do not count. A period whose `nameTo` the SQL never uses must still run on Oracle.

Schema discovery binds the defaults resolved at that moment, and `NULL` for a parameter without one. Columns do not depend on parameter values.

## 3. Document

```json
{
  "parameters": { "period": { "from": "2026-11-01", "to": "2026-11-30" }, "service": "DOA" },
  "asOf": "2026-12-10T15:04:05Z",
  "activeTable": "base",
  "tables": { "base": { "from": "definition", "composables": [] } }
}
```

The server checks `parameters` in every query, download, save and configured document:

- A name the definition does not declare is an error at `parameters.<name>`.
- `text`: a string of at most 200 characters, and one of `choices` when they exist.
- `number`: a JSON number within the decimal range.
- `date`: `yyyy-MM-dd`, within the engine's existing date bounds.
- `period`: an object with `from` and `to`, both dates as above, `to` on or after `from`. Both or neither.
- A missing name takes its default, resolved for this request. A required parameter with no value is an error at its path.
- `asOf`: an ISO 8601 instant with `Z`. A missing `asOf`, or one later than now, becomes now. An earlier one is kept, so a refresh can be re-run as of a moment.

Errors use the existing validation error and document path. Do not add new error codes.

The result's `document` carries the resolved `parameters`, defaults included, and the resolved `asOf`. A client learns the period and cutoff from the result.

**Saved reports** store `parameters` and never `asOf`: the save, update and import paths remove it. A saved report opened later runs with its saved parameters and a new cutoff.

## 4. Schema payload

The schema response gains:

| Field | Value |
|---|---|
| `parameters` | The definition's parameters in order: `name`, `type`, `label`, `required`, `default` resolved for this request (a period default becomes `{ from, to }`), `choices` |
| `timeZone` | The effective IANA zone id: the definition's, or the server's local zone named by its IANA id (a Windows id newer than .NET's conversion table, such as `Alberta Standard Time`, is mapped by the library) |
| `today` | Today's date in that zone, `yyyy-MM-dd` |

A definition without `parameters` sends an empty list and the other two fields still.

## 5. Parameter bar

The element shows the bar above the toolbar when the schema payload has parameters and the element has no `parameter-source`.

- One field per parameter, in order, labelled by `label`:
  - `text` with `choices`: a select, with an empty first option unless `required`.
  - `text` without `choices`: a text input.
  - `number`: a number input.
  - `date`: a date input.
  - `period`: **From** and **To** date inputs, then preset buttons **This month**, **Last month** and **Last quarter**, computed from the payload's `today`.
- **Apply** checks the fields in the browser (required values, `to` on or after `from`), then runs the document with the new `parameters` and no `asOf`, so the server sets the cutoff. Enter in any field applies. A preset sets From and To and applies.
- **Reset** restores every parameter to its default and applies.
- Editing a field runs nothing. A status line then says that the parameters changed and Apply updates the report, until the next query.
- With a `period` parameter, a line under the bar reads "Data through {asOf} ({timeZone})", with `asOf` shifted by the result's `asOfOffsetMinutes` and formatted by `Intl.DateTimeFormat` in UTC, so the browser never needs to know the zone. Without an offset, as in a download-only element, the line formats in the payload's zone, and if the browser rejects that zone it uses UTC for both the time and its label.
- A server validation error shows in the existing error banner.
- The bar is a group named "Report parameters". The status line has `role="status"`. The bar has `part="parameters"`.

## 6. Shared parameters and download-only

### `parameter-source`

`parameter-source="orders-summary"` names the `id` of another `<interactive-report>` in the same document.

- The follower shows no parameter bar.
- The follower runs no query until the source's first `ir-parameters` event.
- On each `ir-parameters` from the source, the follower sets its document's `parameters` to the source's values for the names the follower declares, sets `asOf` to the source's, and runs its document. Names the follower does not declare are dropped. Names the source lacks keep the follower's defaults.
- When no element has that id when the follower loads its report, the follower shows the existing error banner with a localized message.

### `ir-parameters` event

An element with parameters fires `ir-parameters` after a successful query whose resolved `parameters` or `asOf` differ from the previous successful query's, the first load included. `detail` is `{ parameters, asOf }`. It bubbles and crosses the shadow boundary, as the existing events do.

### `download-only`

The boolean attribute `download-only` makes the element:

- a button labelled with `report-title`, or the report's title when that attribute is absent or empty, and a status line with `role="status"`;
- plus the parameter bar, unless it has a `parameter-source`.

It runs no query; its first load is the schema request, after which `getExport` works. **Apply** and presets in its bar only record the values, with `asOf` cleared. With `parameter-source`, it records each `ir-parameters` value and runs nothing.

Selecting the button calls `getExport("csv")` with the current document. The button is disabled while it runs. When the result is `truncated`, no file is saved and the status line says the file was cut at the row limit. Otherwise the browser saves the file under the existing file name.

## Placement in the work plan

Append these rows to the wave table in [work/README.md](work/README.md). They follow WP-15 because the shared engine and client files are owned by visualization packages until then. To run them earlier, the shared-file owner table must be reordered first.

| Wave | Packages | Notes |
|---|---|---|
| 11 | [WP-16 Report parameters engine](work/WP-16-parameters-engine.md) | Engine, payload, demo engine. |
| 12 | [WP-17 Parameter bar](work/WP-17-parameter-bar.md) | First parameter UI. |
| 13 | [WP-18 Shared parameters and download-only](work/WP-18-shared-parameters.md) | |

Add to the shared-file owner table: `ReportDefinition.cs`, `ConfigurationReportDefinitionStore.cs`, `InteractiveReportApiModels.cs`, `InteractiveReportServer.cs`, `ReportState.cs`, `StateStructureValidator.cs`, `ReportStateResolver.cs`, `schemas/report-document.schema.json` and `src/browser-server/schema.js`, `executor.js`, `saved-reports.js` go to WP-16. `src/client/report/element.js`, `skeleton.js` and `state.js` go to WP-17, then WP-18. `docs/EMBEDDING.md` goes to WP-17, then WP-18.

## After this plan: what AppBlocks needs

These are not InteractiveReports work. They are here so the hosts follow.

- The Interactive Report block and report definition nodes let an editor declare `parameters`. A list of values fills `choices` when the definition is built.
- AppBlocks' optional site time zone setting supplies `timeZone` when it is set. When it is not, the server's zone applies, as this specification does.
- The RDAO reporting page replaces its filter, management report and CSV blocks, `reporting.js` and `RdaoReportParameters` with a summary report holding the parameter bar, and download-only followers that name it as `parameter-source`. Its SQL moves from `:APP.rdao*` variables to `periodStart`, `periodEnd`, `periodFrom`, `periodTo` and `asOf`.
