# Integration API

The server-side reference: packages, registration, report definitions, extension points, REST routes and errors. The browser element is described in [Embedding the report](EMBEDDING.md), and the access rules in [Authorization](AUTHORIZATION.md).

## Packages and namespaces

| Package | Namespace | Contents |
|---|---|---|
| `AurorisNet.InteractiveReports` | `InteractiveReport.Client.Json` | REST routes, the packaged viewer and administration pages, and the browser bundle. |
| `AurorisNet.InteractiveReports.AspNetCore` | `InteractiveReport.AspNetCore` | Registration, configuration, authorization and `IInteractiveReportServer`. |
| `AurorisNet.InteractiveReports.Core` | `InteractiveReport.Core.*` | Report models, the expression language, SQL generation, execution and the storage contracts. |
| `AurorisNet.InteractiveReports.Client.FileDownload` | `InteractiveReport.Client.FileDownload` | The CSV, Excel and HTML download route. |
| `AurorisNet.InteractiveReports.Client.GraphQL` | `InteractiveReport.Client.GraphQL` | The query-only GraphQL endpoint for saved reports. |

Each of the three client packages references the ASP.NET Core package, which references Core. All five are released together with one version number.

## Register and map the server

```csharp
using InteractiveReport.AspNetCore;
using InteractiveReport.Client.Json;

var builder = WebApplication.CreateBuilder(args);

var reports = builder.Services.AddInteractiveReports(builder.Configuration);
builder.Services.AddInteractiveReportJson();

var app = builder.Build();
app.UseAuthentication();
app.UseAuthorization();

app.MapInteractiveReportJson("/api/reports")
    .RequireAuthorization("ReportingUsers")
    .RequireRateLimiting("reports");
app.Run();
```

`AddInteractiveReports` reads the `InteractiveReport` section, or the section named by its third argument, and returns an `InteractiveReportBuilder`. `MapInteractiveReportJson` returns a `RouteGroupBuilder`, so endpoint conventions apply to every route under the prefix. The packaged pages and browser assets stay anonymous under such a convention, because they are marked `AllowAnonymous`.

A convention on the route group and a report's own `authorization` setting are separate checks. A group that requires authorization also requires it for a report that sets `allowAnonymous`.

### Builder methods

| Method | What it does |
|---|---|
| `AddConnection(name, factory)` | Registers a factory that returns a new, unopened `DbConnection`. The SQL dialect is detected from the connection type. Registering a name again replaces it. |
| `AddConnection(name, factory, dialect)` | The same, with a declared `ReportDialect`, for wrapper or profiler connection types. |
| `UseSqliteText(options)`, `UseSqliteText(connection, options)` | Names a SQL function and a collation that the application registers on its SQLite connections. See [Text on SQLite](#text-on-sqlite). |
| `UseLogger(logger)` | Sends the package's log events to one `ILogger`. See [Logging](#logging). |
| `UseContextParameterResolver<T>()` | Replaces the claim-based resolver of [context parameters](#context-parameters). `T` is a singleton. |
| `UseRowRestrictions(callback)` | Adds a callback that supplies a SQL predicate for reports whose `sql` contains `{{RowRestriction}}`. See [Row restrictions](AUTHORIZATION.md#row-restrictions). |
| `UseAuthorization(callback)` | Adds an application rule for every protected operation. See [Authorization](AUTHORIZATION.md#direct-callback). |
| `UseAspNetCoreAuthorization()` | Sends every protected operation through ASP.NET Core resource-based authorization. See [Authorization](AUTHORIZATION.md#aspnet-core-resource-handler). |
| `UseAdministrators(callback)` | Makes the application decide who administers. See [Administrators](AUTHORIZATION.md#administrators). |
| `UseUserDirectory(callback)` | Supplies account choices to the administration page. See [Administration user directory](#administration-user-directory). |
| `UseUserProvider<T>()` | The class-based form of the same directory. `T` is scoped. |

### Services

| Service | Use |
|---|---|
| `IInteractiveReportServer` | Runs every report operation with authorization, without HTTP types. The three client packages call it, and so can the application. |
| `IReportAuthorizationService` | The authorization decisions the server makes: report access, actions, administrator status and context parameters. |
| `IReportDefinitionStore` | Resolves a report definition by name. Replaceable. |
| `ISavedReportStore` | Stores saved reports. It makes no access decisions. Replaceable. |
| `ReportExecutor` | Validates and executes a report document against a resolved definition. It performs no authorization. |
| `ReportDefinitionCompiler` | Validates a definition built in code and resolves its connection and dialect. |
| `ConfiguredReportDocumentSynchronizer` | Registers the `documentFiles` of each report in the saved-report store. See [Saved reports](SAVED-REPORTS.md#synchronization). |
| `IrJson.Options` | The `JsonSerializerOptions` of the wire format, for endpoints the application writes. |

## Report definitions

A report definition is one entry under `InteractiveReport:Reports`. Its key is the report name used in every route. The following sections explain how the settings affect report execution.

The server validates every definition when the host starts and again when configuration reloads. A validation failure at startup stops the host. After a reload it produces a coded `500` response for requests to that report.

### Settings and defaults

| Setting | Default | Meaning |
|---|---|---|
| `title` | Made from the report name | The report's display title. |
| `dataSource`, `provider` or `connection` | One of them is required | See [Data sources](#data-sources). |
| `sql` | Required | See [Base SQL](#base-sql). |
| `authorization` | Signed-in users | `allowAnonymous` and `policy`. See [Authorization](AUTHORIZATION.md). |
| `features` | All | See [Features](#features). |
| `contextParams` | None | See [Context parameters](#context-parameters). |
| `parameters` | None | See [Report parameters](#report-parameters). |
| `timeZone` | The server's zone | IANA zone of parameter dates, and of the session on PostgreSQL and Oracle. |
| `columns` | None | `label`, `hideLabel`, `helpText`, `sortable` and `filterable` are [column overrides](EMBEDDING.md#column-overrides). `type` is in [Column types](#column-types). |
| `columnLabels` | None | Column name to display label, a shorter form of `columns.<NAME>.label`. |
| `keyColumns` | None | See [Row order between pages](#row-order-between-pages). |
| `defaultState` | All columns, no filter | The report state shown first. See [Saved reports](SAVED-REPORTS.md). |
| `documentFiles` | None | Saved reports kept as JSON files. See [Saved reports](SAVED-REPORTS.md). |
| `editLink`, `createLink` | None | See [Edit links](EMBEDDING.md#edit-links-create-buttons-and-column-overrides). |
| `maxRows` | 100,000 | Row cap of unpaged queries and downloads. `0` or less means no cap. |
| `maxExportRows` | `maxRows` | Row cap of downloads alone. `0` or less means no cap. |
| `defaultPageSize` | 50 | Rows on a page at first. |
| `maxPageSize` | 1,000 | The largest page a reader can choose. |
| `maxPivotColumns` | 60 | Distinct columns of a pivot. |
| `maxChartPoints` | 1,000 | Points of a chart. |
| `maxChartSeries` | 12 | Series of a chart. |
| `maxCalendarEvents` | 2,000 | Events of a calendar. |
| `visualizationPreview` | `auto` | `auto` or `manual`. |
| `commandTimeoutSeconds` | 30 | Timeout of each database command. |
| `consistency` | `none` | `none` or `snapshot`. |

[Row and time limits](#row-and-time-limits) explains the limits and the last settings.

### Data sources

A definition sets `dataSource` or `connection`, never both.

- `dataSource` without `=` names an entry under `ConnectionStrings`. A missing entry is an error.
- `dataSource` with `=` is a literal connection string.
- `connection` names a factory registered with `AddConnection`. Names that start with `__ir:` are reserved.

For `dataSource`, the server takes the provider from the definition's `provider` setting, or from `ConnectionStrings:{name}_ProviderName`:

| `provider` | `_ProviderName` values | Driver package |
|---|---|---|
| `sqlite` | `Microsoft.Data.Sqlite` | `Microsoft.Data.Sqlite` |
| `sqlServer` | `Microsoft.Data.SqlClient`, `System.Data.SqlClient` | `Microsoft.Data.SqlClient` |
| `postgres` | `Npgsql` | `Npgsql` |
| `oracle` | `Oracle.ManagedDataAccess.Client` | `Oracle.ManagedDataAccess.Core` |

The SQL dialect always follows the connection. At startup the server creates each `dataSource` connection once, unopened, to confirm that the driver is installed.

### Text on SQLite

SQLite changes the case of the letters A to Z only and orders text by code point. A search for `ecole` does not find `École`, and every name that starts with an accented letter comes after `Z`. An application that registers a function and a collation on its own SQLite connections can name them, and the reports then match and order text by them:

```csharp
using InteractiveReport.Core.Model;

builder.Services.AddInteractiveReports(builder.Configuration)
    .AddConnection("MainDb", _ =>
    {
        var connection = new SqliteConnection("Data Source=reports.db");
        connection.CreateFunction("app_fold", (string? text) => text is null ? null : Fold(text), isDeterministic: true);
        connection.CreateCollation("APP_ORDER", (left, right) => French.Compare(left, right));
        return connection;
    })
    .UseSqliteText(new SqliteTextOptions { FoldFunction = "app_fold", Collation = "APP_ORDER" });
```

- `FoldFunction` takes the place of `LOWER` on both the column and the searched text: in the toolbar search, the search of the value picker, `CONTAINS`, `STARTS_WITH`, `ENDS_WITH` and `WILDCARD_MATCH`, and in an `=` or `<>` comparison that applies `LOWER`, or `UPPER`, to both sides. The function must return `NULL` for `NULL` and leave `%`, `_` and `\` as they are.
- `Collation` is added to `ORDER BY` for text columns. Two values that it holds equal are then ordered by code point. The headings of a pivot keep code-point order.
- Groups, control breaks and distinct values are still told apart exactly.

Both are off by default. With a connection name as its first argument, `UseSqliteText` sets the options of that connection alone. The setting applies to SQLite connections registered with `AddConnection`. A `dataSource` is opened by the package, which registers nothing, so it keeps SQLite's own rules. Code that fills in a `ReportDefinition` without `ReportDefinitionCompiler` sets `ReportDefinition.SqliteText` itself.

### Base SQL

`sql` is the base `SELECT`. The engine wraps it as a derived table named `ir_base` and binds its placeholders. The following rules apply:

- It must not end with a top-level `ORDER BY`. Sorting belongs to the report document.
- Context parameter names of the form `p0`, `p1`, and so on are reserved for the engine.
- The marker `{{RowRestriction}}` asks the application's row-restriction callback for a predicate. Any other `{{...}}` expression in executable SQL is an error.

### Column types

Each column of the base query has one type: `text`, `number`, `date`, `bool` or `other`. The type decides which filters, expression functions, aggregates and format masks the report offers, and the toolbar search covers every `text` column.

SQL Server, PostgreSQL and Oracle report the type of every column. SQLite does not: it gives a calculated column such as `COALESCE(NICKNAME, NAME)` or `PRICE * QTY` no type, and it has no date type, so a date in a `TEXT` column is text. Two rules apply there:

- A calculated column is `text`. Search, the value picker and the text functions read it with `CAST(… AS TEXT)`. A comparison with a number or a date still uses the stored value, so `TOTAL > 5` works.
- `columns.<NAME>.type` declares what a column holds, as `text`, `number` or `date`:

```json
{
  "sql": "SELECT ID, PRICE * QTY AS TOTAL, PHONE, POSTED_AT FROM ITEMS",
  "columns": {
    "TOTAL": { "type": "number" },
    "PHONE": { "type": "text" },
    "POSTED_AT": { "type": "date" }
  }
}
```

Declare `number` for a calculated amount, to get sums, averages and number formats. Declare `date` for a column that holds ISO text such as `2026-12-31` or `2026-12-31T22:09:25Z`, to get date filters, date formats and the calendar. Declare `text` for an integer that is an identifier, so that search finds part of it. A declaration describes the stored values and does not convert them: a `number` column that holds the text `'12'` is compared as text, so cast it in the SQL.

A declared type is ignored on the other databases. A column of a binary type is `other` unless its type is declared.

### Currency amounts

A currency is part of a column's format mask, in the report state under `formats`. The mask is an Excel number format, so the symbol or code goes where the mask puts it:

| Mask | English | Canadian French |
|---|---|---|
| `$#,##0.00` | `$1,234.50` | `$1 234,50` |
| `#,##0.00 $` | `1,234.50 $` | `1 234,50 $` |
| `#,##0.00 "CAD"` | `1,234.50 CAD` | `1 234,50 CAD` |

The separators follow the reader's language. The symbol and its place do not, and no amount is converted. For readers of both languages, `#,##0.00 "CAD"` reads well in each.

### Row order between pages

A page is a separate query, and a database may return rows with equal sort values in a different order each time. SQL Server promises no order for them under `OFFSET … FETCH`. A row can then appear on two pages while another appears on none.

Name the columns that together identify a row, and the report adds them after the reader's sort:

```json
{
  "sql": "SELECT ORDER_ID, CUSTOMER, STATUS FROM ORDERS",
  "keyColumns": ["ORDER_ID"]
}
```

The setting applies to every database, to downloads and to a report without a sort. A key column need not be visible. A group or pivot view orders by its own dimensions, which identify its rows, and skips a key that it no longer has. A name that the query does not return is skipped with a warning in the log. Without `keyColumns` the order of equal rows is the database's choice.

### Features

`features` lists the feature tokens a report offers. Without the setting, a report offers all of them. Tokens are matched without regard to case, and an unknown or repeated token fails validation.

| Token | What the UI shows |
|---|---|
| `search` | The toolbar search box. |
| `columns` | The Columns dialog and **Hide Column**. |
| `rename` | **Rename** in the column heading menu. |
| `columnSettings` | The Column Settings dialog. |
| `filter` | Filters. |
| `sort` | Sorting. |
| `pagination` | The Pagination menu and the pager buttons. |
| `controlBreak` | Control breaks. |
| `highlight` | Highlights. |
| `aggregate` | Aggregates. |
| `compute` | Computed columns. |
| `groupBy` | The Group By view. |
| `pivot` | The Pivot view. |
| `chart` | The Chart view. |
| `calendar` | The Calendar view. |
| `savedReports` | Save, Save As, Delete and the saved-report selector. |
| `download` | The Download menu. |

**Only two tokens are enforced by the server.** Without `download`, the download route answers `403` with `IR-1100`. Without `savedReports`, creating a saved report answers the same; existing saved reports can still be updated and deleted. The other tokens only hide controls: the query route accepts any valid report document, and page JavaScript can [override the controls](EMBEDDING.md#client-controls). Use context parameters and row restrictions to limit data.

The configuration binder reads an empty JSON array as an absent setting, so `"features": []` offers every feature. To lock a report down, list the one or two features it keeps.

### Context parameters

A context parameter is a parameter of the base SQL that the server resolves for each request. A report document cannot set it.

```json
{
  "sql": "SELECT * FROM ORDERS WHERE TENANT_ID = @tenantId",
  "contextParams": {
    "tenantId": { "claim": "tenant_id" }
  }
}
```

Write the placeholder in the provider's own syntax: `@name` on SQL Server and SQLite, `:name` on Oracle. The default resolver binds the value of the named claim, or `NULL` when the caller has no such claim.

Register a resolver when the value comes from another trusted source:

```csharp
using System.Security.Claims;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;

public sealed class TenantContextResolver(ITenantAccessor tenants) : IContextParameterResolver
{
    public ValueTask<object?> Resolve(
        string name,
        ContextParamSpec spec,
        ClaimsPrincipal? user,
        CancellationToken ct = default)
        => name.Equals("tenantId", StringComparison.OrdinalIgnoreCase)
            ? ValueTask.FromResult<object?>(tenants.RequiredTenantId)
            : throw new InvalidOperationException($"Unknown context parameter '{name}'.");
}

builder.Services
    .AddInteractiveReports(builder.Configuration)
    .UseContextParameterResolver<TenantContextResolver>();
```

The resolver is a singleton, so its dependencies must be safe to hold for the life of the application.

### Report parameters

Use report parameters when a reader needs to choose values inside the base SQL. Declare them in the order the reader should see them. The server binds the choices on queries, value lookups and downloads. Use context parameters or row restrictions for access control.

```json
{
  "sql": "SELECT * FROM ORDERS WHERE ORDERED_AT >= @periodStart AND ORDERED_AT < @periodEnd AND (@region IS NULL OR REGION = @region)",
  "parameters": {
    "period": { "type": "period", "label": "Reporting period", "required": true, "default": "thisMonth" },
    "region": { "type": "text", "label": "Region", "choices": [
      { "value": "NORTH", "label": "North" }, { "value": "SOUTH", "label": "South" }
    ] }
  }
}
```

A definition can declare up to 20 parameters. Use an ASCII letter for the first character of a name, followed by up to 29 letters, digits or underscores. Names, including the period suffixes below, must be distinct without regard to case and cannot reuse a context parameter name, `asOf` or `asOfSeconds`. Supply a label of 1–100 characters. Set `required` to require a value. A missing key takes its default.

| Type | Document value | Default and binding |
|---|---|---|
| `text` | A string up to 200 characters | A string default. The server trims the value and binds empty text as SQL NULL. Optional `choices` lists 1–200 distinct values with display labels. |
| `number` | A JSON number in the decimal range | A numeric default. The server binds a decimal. |
| `date` | A date such as `"2026-02-01"` | A fixed date or `"today"`. The server binds the date at midnight without a time zone. |
| `period` | For example, `{ "from": "2026-02-01", "to": "2026-02-28" }` | `"thisMonth"`, `"lastMonth"` or `"lastQuarter"`. Both dates are inclusive and `to` must be on or after `from`. |

A period named `period` supplies `periodFrom` and `periodTo` as civil dates. For timestamp columns, use `>= @periodStart AND < @periodEnd`. The start is local midnight on the first date, converted to UTC. The exclusive end is local midnight after the last date, capped at `asOf`. When the zone skips midnight, the engine advances in 30-minute steps to the first valid time. Use the provider's placeholder syntax. Only placeholders referenced in the base SQL are bound.

For arithmetic that must run on more than one database, `periodStartSeconds`, `periodEndSeconds` and `asOfSeconds` bind the start, the capped end and the cutoff as whole seconds since 1970-01-01 UTC, as 64-bit integers. Both period names are `NULL` when the period has no value. For example, `(@asOfSeconds - @periodStartSeconds) / 3600` counts whole hours on SQL Server and SQLite alike.

On Oracle, `timeZone` sets the session's zone with `ALTER SESSION`. Pooled connections keep it after the report returns them, so other code that shares the pool inherits it. Give such code its own pool, or set the same zone on every definition that shares the connection.

Post chosen values as the document's `parameters` object. The result document echoes the resolved values and UTC `asOf`. Omit `asOf` for a fresh cutoff, or pass an earlier instant ending in `Z` to reuse it across queries and downloads. A future instant resolves to the server's current time. A saved report stores its parameters and receives a fresh cutoff when opened.

The schema response includes the ordered `parameters` list. Each entry describes its `name`, `type`, `label`, `required`, resolved `default` and `choices`. Reports with no parameters return an empty list.

The schema also includes `timeZone` and `today` in that zone. The example uses the server's local zone. To override it, set `timeZone` on the definition to an IANA id. For example, `Etc/GMT+6` means UTC−6 for every date.

.NET applies the zone's rules at each period boundary and at the cutoff. The server returns an IANA label when available and keeps the system id otherwise. The viewer uses `asOfOffsetMinutes` to display the cutoff. If the offset is absent, it displays and labels the cutoff in UTC.

### Row and time limits

`maxRows` caps unpaged queries and downloads. A page size of `0` means all rows, up to `maxRows`. `maxPageSize` must not exceed a positive `maxRows`, and `defaultPageSize` must lie between 1 and `maxPageSize`.

`maxExportRows` gives downloads their own cap. When it is not set, downloads use `maxRows`. `0` or a negative value downloads all rows. It does not change queries or printing.

Calendar downloads ignore the visible date range and use the download cap. CSV, Excel and HTML list the calendar columns with their configured labels and formats.

`maxChartSeries` caps the number of distinct series in a chart. The default is 12 and the allowed range is 1–50. `maxChartPoints` counts result rows, including each label and series pair in a grouped chart and repeated coordinates in an each-row chart.

`maxCalendarEvents` caps the events returned by a calendar query. The default is 2,000 and the allowed range is 1–10,000. The result includes the full matching count in `totalRows`.

`visualizationPreview` controls when the visualization dialog previews a draft. The default, `"auto"`, updates the preview after the reader changes a field. With `"manual"`, the reader selects Preview to run it. The schema response includes the effective setting.

`consistency: "snapshot"` runs every statement of one request in one snapshot: a `SNAPSHOT` transaction on SQL Server, a read-only transaction on Oracle, `REPEATABLE READ` on PostgreSQL and a read transaction on SQLite. The request fails when the database cannot provide the snapshot. On SQL Server that means `ALLOW_SNAPSHOT_ISOLATION` is off.

## Call the server from application code

`IInteractiveReportServer` gives an endpoint written by the application the same definition lookup, authorization, row restriction and context parameters as the packaged routes:

```csharp
using InteractiveReport.AspNetCore;
using InteractiveReport.Core.Model;

app.MapPost("/internal/orders/query", async (
    ReportState state,
    HttpContext http,
    IInteractiveReportServer reports,
    CancellationToken ct) =>
{
    var result = await reports.Query(
        "orders",
        state,
        InteractiveReportHttpRequest.Context(http),
        ct);

    return result.Failure is null
        ? Results.Json(result.Value!, IrJson.Options)
        : InteractiveReportHttpResult.Failure(result.Failure, http);
});
```

Each method returns an `InteractiveReportServerResult<T>` with either `Value` or `Failure`. Pass a failure to `InteractiveReportHttpResult.Failure` unchanged: it applies the status codes and the error shape described under [Errors](#errors).

| Method | Operation |
|---|---|
| `ListConfigurations` | The reports the caller may view. |
| `GetSchema` | Columns, default document, features and limits of one report. |
| `Query`, `QueryForDownload` | Run a submitted report document. The second authorizes `Export` and requires the `download` feature. |
| `Lov` | Distinct values of one column. |
| `ListSavedReports`, `LoadDocument`, `LoadDefaultDocument` | List and load saved reports. |
| `SaveDocument`, `UpdateDocument`, `DeleteDocument` | Change saved reports. |
| `ExportDocument`, `ImportDocument` | Download and upload a saved report as a document file. |
| `ListAdministrators`, `SetAdministrators`, `ListAuthorizationUsers` | Administration. |
| `DescribeIdentity` | The `whoami` answer. |

## Execute in process

`ReportExecutor` runs a report document without authorization. The caller resolves the definition and supplies the context parameters, and so becomes the trust boundary. Use it for background work. In a request, use `IInteractiveReportServer`.

```csharp
using InteractiveReport.Core.Definitions;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;

var definition = await definitions.Find("orders", ct)
    ?? throw new KeyNotFoundException("Report 'orders' was not found.");

var contextParams = new Dictionary<string, object?> { ["tenantId"] = tenant.Id };

var result = await executor.Query(definition, state, contextParams, ct);

var values = await executor.Lov(definition, new ReportLovRequest
{
    Document = state,
    Table = state.ActiveTable,
    Column = "STATUS",
    Search = "pen",
}, contextParams, ct);
```

`values.Items` holds at most `ReportExecutor.MaxLovItems` (50) values. The executor rejects a definition whose SQL still contains `{{RowRestriction}}`.

## File downloads

```csharp
using InteractiveReport.Client.FileDownload;

builder.Services.AddInteractiveReportFileDownload();
// After builder.Build():
app.MapInteractiveReportFileDownload("/api/download");
```

`POST {prefix}/{name}/{format}` accepts a report document and returns it as `csv`, `xlsx` or `html`. The route:

1. Replaces the document's paging with all rows.
2. Authorizes the `Export` action and requires the `download` feature.
3. Runs the document as an ordinary query, capped at `maxExportRows`, or at `maxRows` when that is not set.
4. Sets the response header `X-IR-Truncated` to `true` when the cap cut the result.

The file is named after the definition's `title`, or its name when it has none, followed by the first and last date of each period parameter, such as `Cases-2026-10-01-2026-10-31.csv`. Letters, digits, `.`, `-` and `_` are kept; every run of other characters, path separators and control characters included, becomes one `-`, and the name keeps at most 120 characters before its extension. A title with letters outside ASCII is sent in the header's UTF-8 `filename*`, which the browser element reads.

CSV applies the report's labels and format masks, writes a link column as its link text and an image column as its URL, and omits hidden renderer source columns. Text that a spreadsheet would read as a formula is neutralized. The file starts with a UTF-8 byte order mark.

Excel (`xlsx`) is a workbook with one sheet, which opens the same way whatever the regional settings of the computer. It holds the same columns, labels and rows as the CSV file, and its headings stay in view.

- Numbers and dates are written as numbers and dates, with the report's format masks as their Excel number formats. Excel shows them with the separators and month names of its own language.
- Text is written as text. A phone number keeps its leading zero, and text that starts with `=` is never a formula.
- A number with more than 15 significant digits is written as text, because Excel would round it. A date before March 1, 1900 is text as well.
- Excel holds at most 32,767 characters in a cell, and longer text is cut there with an ellipsis. A report with more than 1,048,576 rows or 16,384 columns is refused with `422` and `IR-1102`.

`XlsxReportPresentation.WriteToAsync(stream, title, result)` writes the same workbook for the application's own use.

HTML is one document with its styles included: labels, masks, control breaks and totals, with a data table in place of a chart. It is refused with `422` and `IR-1102` when the row cap cut the result or the document exceeds 4,194,304 characters. `HtmlReportPresentation.Render(title, result)` produces the same HTML for the application's own printing or document service; its optional arguments choose the paper (`A3`, `A4`, `A5`, `Letter`, `Legal` or `Tabloid`), landscape orientation, a line of the application's own text under the title and the culture.

### Language of a file

A file is written in English or Canadian French. The route takes the language from the query parameter `appCulture`, in which the browser element states the language of its page, then from the application's request localization, then from `Accept-Language`, and otherwise uses English. Any French culture gives Canadian French, and any other culture gives English.

| Format | What follows the language |
|---|---|
| HTML | The `lang` attribute, every word the document adds, the headings the server makes up (`sum(Amount)` becomes `Somme de Amount`), the separators of numbers, and the month and weekday names of date masks. |
| Excel | The headings the server makes up, the labels of pivot total rows, and a number that is written as text. Excel formats the other values itself. |
| CSV | The headings the server makes up and the labels of pivot total rows. Values keep their invariant form, because programs read them. |

The application's own code passes a `CultureInfo` to `HtmlReportPresentation.Render` or `CsvReportPresentation.Render`. Without one they write English. `InteractiveReportHttpRequest.Culture(http)` gives the culture that the route would choose for a request. An application's own `IInteractiveReportDownloadWriter` receives the culture when it implements the `Write` member that has one.

An unknown format answers `400` with `IR-1101`. The formats come from the registered `IInteractiveReportDownloadWriter`, which an application can replace with its own.

## Replace the definition store or the saved-report store

The built-in `IReportDefinitionStore` reads configuration. Replace it after `AddInteractiveReports` to load definitions from elsewhere:

```csharp
using InteractiveReport.Core.Definitions;
using Microsoft.Extensions.DependencyInjection.Extensions;

builder.Services.Replace(
    ServiceDescriptor.Singleton<IReportDefinitionStore, DatabaseReportDefinitionStore>());
```

A custom store is responsible for every report it returns:

- Return a new `ReportDefinition` object for each call, with `Name`, `Connection` and `Dialect` set. `ReportDefinitionCompiler.Compile(name, definition)` copies and validates a definition and resolves its connection the way the built-in store does.
- Implement `IReportDefinitionAuthorizationStore` as well when the store can return a report's name and `authorization` block cheaply. The server then checks access before it loads the full definition.
- Set `ReportDefinition.SourceName` when several report names are variants of one source report. Authorization and row-restriction callbacks receive it as `SourceReportName`. It grants nothing by itself.

A replaced store no longer serves the configured reports or the built-in `__saved-reports` listing behind the administration page.

`ISavedReportStore` is replaceable in the same way. Its methods only store and read: the server makes the ownership and visibility decisions. An implementation must return detached copies and honor the compare-and-swap arguments of `Update`, `Delete` and `ReplaceDefault`.

## Administration user directory

The administration page lets an administrator pick accounts when reassigning a saved report or editing the administrator list. Each picker searches `GET {prefix}/admin/users`, which merges two sources:

- the identities the server already knows: configured and database administrators, saved-report owners and the caller;
- an optional directory supplied by the application, which adds display names.

The lookup offers choices only. It grants no access, and a picker also accepts an identity value typed in full.

Register the directory as a callback that answers a search with .NET identities:

```csharp
using System.Security.Claims;
using InteractiveReport.AspNetCore;

reports.UseUserDirectory(async (search, ct) =>
{
    var users = search.RequestServices.GetRequiredService<UserManager<AppUser>>();
    var principals = search.RequestServices
        .GetRequiredService<IUserClaimsPrincipalFactory<AppUser>>();
    var matches = await users.Users
        .Where(user => search.Search == null || user.UserName!.Contains(search.Search))
        .OrderBy(user => user.UserName)
        .Take(search.Limit)
        .ToListAsync(ct);

    var identities = new List<ClaimsIdentity>();
    foreach (var user in matches)
        identities.Add((await principals.CreateAsync(user)).Identities.First());
    return identities;
});
```

`InteractiveReportUserSearch` carries the `Administrator` principal, the trimmed `Search` text (`null` when the picker opens without text), the result `Limit` and the `RequestServices`.

The server reads each identity's value the way it reads a signed-in caller's, so the value an administrator picks is the value that account has when it signs in. The display name is the identity's `Name`, then a `name`, `preferred_username`, UPN or email claim, then the identity value. An identity without a usable value fails the lookup with a `500`.

`UseUserProvider<T>()` registers a class in place of the callback. Its one method returns display names and identity values directly:

```csharp
public sealed class ReportUserProvider(IApplicationUsers users) : IInteractiveReportUserProvider
{
    public async ValueTask<IReadOnlyCollection<InteractiveReportUser>?> SearchUsers(
        InteractiveReportUserSearch search,
        CancellationToken ct = default)
        => (await users.Search(search.Search, search.Limit, ct))
            .Select(user => new InteractiveReportUser(user.DisplayName, user.SubjectId))
            .ToArray();
}
```

An entry with an empty display name or value, or two entries with one value, fail the lookup.

Directory entries come first, in the directory's order. Known identities follow in alphabetical order. `null` or an empty answer leaves the known identities. `UserDirectory:MaxResults` bounds the merged answer, and `truncated` is `true` when the directory filled the limit, so the page asks for a narrower search. `UserDirectory:CacheSeconds` reuses the directory's answer to a lookup without search text, for each administrator. Searches are never cached, and known identities are read on every lookup.

## REST routes

The table uses the default prefixes. Every route that reads a request body requires `Content-Type: application/json`, with or without a `charset`. ASP.NET Core routing answers another content type with an empty `415`, and the route answers a request with no `Content-Type` with `415` and `IR-1103`. A browser sends a POST without a content type to a same-site URL with the signed-in person's cookie and no CORS preflight, so the requirement keeps a page on a sibling subdomain from saving or uploading on that person's behalf. Responses carry `Cache-Control: no-store`, except the browser assets, which use `no-cache` with an `ETag`.

The scripts and help pages are packed with a Brotli and a gzip copy, and the route serves the one that the browser's `Accept-Encoding` ranks highest, with `Vary: Accept-Encoding` and an `ETag` for each form. `ir.js` is then about 84 kB and not 310 kB, with no compression set up on the site. Response compression in ASP.NET Core or IIS leaves these answers alone, because they are encoded already.

| Method and route | What it does |
|---|---|
| `GET /api/reports` | Lists the configured reports the caller may view, as `{ name, title }`, ordered by title. |
| `GET /api/reports/{name}/schema` | Returns the report's columns, default document, features, limits, expression functions, link settings, ordered parameters, effective time zone and today's date. |
| `POST /api/reports/{name}/query` | Runs the posted report document and returns a result with rows and the accepted `document`. |
| `POST /api/reports/{name}/lov` | Returns at most 50 distinct values of one column of the posted document. |
| `GET /api/reports/{name}` | Lists the saved reports of one report that the caller may load. Administrators receive all of them. |
| `GET /api/reports/{name}/default` | Loads the report's default document with its data, as `{ summary, result }`. `?pageSize=n` sets the first page size. |
| `GET /api/reports/{name}/{id}` | Loads one saved report with its data, as `{ summary, result }`. |
| `POST /api/reports/{name}/saved` | Creates a saved report from `{ title, state, isGlobal }`. Answers `201`. |
| `PUT /api/reports/{id}` | Updates a saved report. `title`, `state`, `isGlobal`, `isDefault` and `owner` are each optional. |
| `DELETE /api/reports/{id}` | Deletes a saved report. Answers `204`. |
| `POST /api/download/{name}/{format}` | Returns the posted report document as a `csv`, `xlsx` or `html` file. Mapped by the file-download package. |
| `GET /api/reports/whoami` | Returns the caller's identity value, administrator status and claims. Answers `404` unless `WhoamiEnabled` is `true`. |
| `GET /api/reports/admin/users` | Searches account choices with the optional `search` query (at most 200 characters). Returns `{ items, truncated }`. |
| `GET /api/reports/admin/administrators` | Returns `{ configured, database, managedByApplication }`. |
| `PUT /api/reports/admin/administrators` | Replaces the database administrator list with `{ identities }`. Answers `204`. |
| `GET /api/reports/admin/saved/{id}/document` | Downloads a saved report as a `{ title, default, state }` document file. |
| `POST /api/reports/admin/{name}/documents` | Imports a document file as a private saved report of the caller. Answers `201`. |
| `GET /api/reports/ui/{file}` | A packaged browser asset: `ir.js`, `ir-admin.js`, `ir-chart.js`, their source maps and `help.{locale}.html`. Anonymous. |
| `GET /api/reports/{name}/view` | The packaged viewer page. `?saved-report=id` opens a saved report. Anonymous. |
| `GET /api/reports/admin` | The packaged administration page. Anonymous. |

The routes under `/admin`, except the page itself, require an administrator. `MapInteractiveReportJson` attaches summaries, tags, and request and response types to the data routes for the application's OpenAPI generator.

### Saved-report summaries

A summary has `id`, `reportName`, `title`, `isGlobal`, `isDefault`, `mine`, `isReadOnly` and `modifiedUtc`. `id` is a database-generated integer, unique across all reports, and a JSON number. `isReadOnly` marks a document that comes from a `documentFiles` entry.

A saved report that does not exist, belongs to another report, or is hidden from the caller answers `404` with `IR-1002` in each case.

### Loading

`GET {name}/{id}` and `GET {name}/default` run the stored document and return it with its data, so a client needs no second request. When the stored document cannot be read or fails validation or execution, the server tries the report's stored default, then a default built from the definition. Each is tried once. `summary` describes the document that succeeded and is `null` for the built default. A denial stops the load at once.

Loading never writes. A document that failed stays as it was.

`POST {name}/query` runs the posted document once, with no fallback. The document needs no saved-report id: a client may post a changed copy of a loaded document or one it built itself.

### Report documents

```http
POST /api/reports/orders/query HTTP/1.1
Content-Type: application/json

{
  "page": { "index": 1, "size": 50 },
  "search": "acme",
  "activeTable": "base",
  "tables": {
    "base": {
      "from": "definition",
      "composables": [
        { "kind": "filter", "filters": [ { "expr": "STATUS = 'Open'" } ] },
        { "kind": "sort", "sorts": [ { "col": "AMOUNT", "dir": "desc" } ] },
        { "kind": "select", "columns": [ "ORDER_ID", "CUSTOMER", "AMOUNT" ] }
      ]
    }
  }
}
```

A document holds named tables and names one as `activeTable`. Each table reads `from` the reserved name `definition` or from another table, and carries a list of composables:

| `kind` | Properties |
|---|---|
| `filter` | `filters`: `expr`, `enabled` |
| `compute` | `computed`: `id`, `label`, `expr`, `enabled` |
| `sort` | `sorts`: `col`, `dir` (`asc`, `desc`), `nulls` (`first`, `last`) |
| `select` | `columns`: the visible columns, in order |
| `labels` | `labels`: column name to heading |
| `formats` | `formats`: column name to `mask`, `align`, `bold`, `italic`, `fg`, `bg`, `classes`, `displayAs`, `urlColumn`, `textColumn`, `command`, `keyColumn` |
| `break` | `breaks`: column names |
| `aggregate` | `aggregates`: `col`, `fn` |
| `highlight` | `highlights`: `id`, `name`, `sequence`, `scope` (`row`, `cell`), `col`, `style` (`bg`, `fg`), `expr`, `enabled` |
| `group` | `by`, `values`: `id`, `col`, `fn` |
| `pivot` | `rows`, `cols`, `values`, `totals` |
| `chart` | `type` (`bar`, `line`, `area`, `pie`, `scatter`, `bubble`, `kpi`), `label`, `values` (one to eight metrics, each with a stable `id`), `series`, `stack`, `hole`, `bucket`, `weekStart`, `orientation`, `sort`, `labelAxisTitle`, `valueAxisTitle` |
| `calendar` | `start`, `end`, `title`, `category`, `layout` (`month` by default, `week` or `list`), `weekStart` (`monday` or `sunday`) |

For bar, line and area charts with several metrics or a `series`, each metric requires `fn`. These charts accept one metric when a series is present and sort by label. Pie accepts one metric and supports `hole`. Bar and area support `stack: "stacked"` for non-negative values.

Scatter uses two metrics (x, y). Bubble adds a third metric for its non-negative size. Without a label, each input row produces one point and every metric omits `fn`. With a label, every metric requires `fn` and each label or label/series pair produces a point. Both types accept axis titles. KPI takes one to eight aggregates and returns one row, including for an empty input.

For a bar, line, area or pie chart with one metric and no series, supply a numeric `col` and omit `fn` to return each row’s value. Use `fn: "count"` without a `col` to count rows per label. The output column name is the metric’s `id`. Group and pivot metrics require both `col` and `fn`.

`fn` is `count`, `sum`, `avg`, `median`, `min`, `max` or `countDistinct`. A table holds at most one of `group`, `pivot` and `chart`; a second view of the same data is a second table that reads from the first. The order of composables in the list does not change the result: [Architecture](ARCHITECTURE.md#operation-order) gives the order the engine applies them in. The [JSON Schema](../schemas/report-document.schema.json) describes the whole format, and the [User guide](USER-GUIDE.md#writing-expressions) the expression language.

A calendar table can also contain computed columns, filters, labels and formats. `start` must name a filterable, sortable date column. The optional `end` must name a filterable date column. The required `title` accepts any column except `other`, and the optional `category` accepts text, number or bool. Rows with a start date appear in ascending order by start and title. A missing end or an end before the start makes a single-day event.

A calendar request may include `"range": { "from": "2026-11-29", "to": "2027-01-03" }` alongside `page`. The dates use `YYYY-MM-DD`. The interval includes `from`, excludes `to` and can span 1 to 400 days. The server returns events overlapping the interval. Omitting `range` includes all matching dates. Other active views ignore `range` and omit it from the returned document.

A document may hold at most 64 tables and 512 composables, with 20 computed columns, 50 filters and 50 highlights. Search text is at most 200 characters. An expression is at most 2,000 characters and 64 levels deep, where each operator in a chain such as `A + B + C` is one level.

Use the `document` of a successful response as the new state. The server adds a `schema` list to each table for editors, and moves settings that no longer apply, such as a sort on a removed column, into the result's `ignored` list instead of failing. A table's `schema` in a posted document is never trusted.

A result holds `columns`, `availableColumns`, `rows`, `page`, `totalRows`, `aggregates`, `breakTotals`, `breakContinues`, `highlights`, `ignored`, `configuredLabels`, `elapsedMs`, `asOfOffsetMinutes` and `document`. `configuredLabels` is the definition's label map; a client applies the document's `labels` over it. `asOfOffsetMinutes` is the report zone's offset from UTC at the cutoff, in minutes, or `null` when the document has no cutoff. A client can show the cutoff on the report's clock by adding it to the UTC instant, without asking the browser to know the zone.

### Numbers in JSON

64-bit integers and decimals in rows are written as strings in invariant format, so a JavaScript client does not round them. Their column still reports `type: "number"`. 32-bit integers and floating-point values are JSON numbers.

### List of values

```http
POST /api/reports/orders/lov HTTP/1.1
Content-Type: application/json

{
  "document": { "activeTable": "base", "tables": { "base": { "from": "definition" } } },
  "table": "base",
  "column": "CUSTOMER",
  "search": "ac"
}
```

```json
{
  "table": "base",
  "column": "CUSTOMER",
  "type": "text",
  "items": ["Acme Corp", "Acme Services"],
  "truncated": false
}
```

The server compiles the complete posted document, so its filters and computed columns apply, and reads the one column of its active table. `table` must name that active table. `search` is an optional partial match that ignores case, applied before the limit of 50. On SQLite, case folding is ASCII-only unless the application [names its own function](#text-on-sqlite), so accented letters match by exact case, and the values of a calculated column are returned as text. The route authorizes the `Query` action.

## Errors

Every failure of a data route is one JSON object:

```json
{
  "code": "IR-1201",
  "description": "One or more report settings are invalid.",
  "title": "Report state failed validation",
  "details": "tables.base.composables[0].filters[0].expr: unknown column 'OLD_NAME'"
}
```

`code` identifies the failure and does not change between versions or languages. `title` and `description` are English text that a client may replace by code. `details` carries what is specific to the request. An unexpected failure answers `500` with a `traceId` that matches the server log, and no other detail.

| Status | When |
|---|---|
| `400` | The request or report document is invalid. |
| `401` | The operation needs a signed-in caller. The response carries `WWW-Authenticate: InteractiveReport`. |
| `403` | The caller is signed in and the operation is denied or the feature is off. |
| `404` | The report or saved report does not exist, or the caller may not know that it does. Only `code`, `title` and `description` are returned. |
| `409` | A saved-report title is taken, or configuration owns the default. |
| `413` | The posted query, list-of-values or download document, or the body of a save, update or import, exceeds 1 MiB. The server checks access before reading a query, list-of-values or download document. |
| `415` | The request body is not declared as JSON. A request with no `Content-Type` receives `IR-1103`; another content type receives an empty body. |
| `422` | An HTML download would be incomplete, or an Excel download would not fit on a sheet. |
| `500` | An unexpected failure, with `traceId`. |

| Code | Meaning |
|---|---|
| `IR-1000` | Authentication required. |
| `IR-1001` | Report not found, or access is hidden. |
| `IR-1002` | Saved report not found, or access is hidden. |
| `IR-1003` | Endpoint not available (`whoami` is off). |
| `IR-1004` | Authorization denied. |
| `IR-1005` | An authorization callback, handler or policy failed unexpectedly. |
| `IR-1100` | The feature is not enabled for the report. |
| `IR-1101` | Unsupported download format. |
| `IR-1102` | The download exceeds the row cap, the HTML size limit or the size of an Excel sheet. |
| `IR-1103` | A route that reads a body received a request with no `Content-Type`. Send the body as `application/json`. |
| `IR-1104` | The posted report document, or the body of a save, update or import, exceeds 1 MiB. |
| `IR-1200` | The report document is not valid JSON. |
| `IR-1201` | The report document failed validation. `details` lists a path and message for each error. |
| `IR-1202` | The report could not be processed. |
| `IR-1300`, `IR-1303` | The save or update request is not valid JSON. |
| `IR-1301` | The saved-report title must have 1 to 200 characters. |
| `IR-1302` | The request must include report state. |
| `IR-1304` | The owner must be a non-empty identity value of at most 400 characters. |
| `IR-1305`, `IR-1306`, `IR-1307` | An uploaded document file is not valid JSON, has an invalid title, or has no state. |
| `IR-1309` | A saved report with this title already exists. |
| `IR-1310` | A configured document uses this title. |
| `IR-1311` | Configured documents cannot be updated or deleted. |
| `IR-1312` | The default cannot be unset. Select another default. |
| `IR-1313` | Configuration selects the default, so the API cannot replace it. |
| `IR-1400`, `IR-1406` | The administrator list request is not valid JSON, or has no `identities` list. |
| `IR-1402` | An identity must have 1 to 400 characters. |
| `IR-1405` | User search text may have at most 200 characters. |
| `IR-1500` | The GraphQL endpoint accepts HTTP POST only. |

`GET {name}/default` answers an invalid `pageSize` with an ASP.NET Core validation problem, not with this shape.

## Logging

The package writes no log output until the application supplies a logger, during registration or when mapping the routes:

```csharp
var reportLogger = app.Services.GetRequiredService<ILoggerFactory>()
    .CreateLogger("InteractiveReport");
app.MapInteractiveReportJson("/api/reports", reportLogger);
```

| Level | Events |
|---|---|
| `Information` | Startup validation, each request with its status and duration, queries, saved-report changes and document synchronization. |
| `Debug` | Authorization decisions, schema-cache activity and the SQL text of each command. |
| `Warning`, `Error` | Fallbacks, skipped settings and failures, with the request's trace id. |

Request bodies and SQL parameter values are never logged.

## GraphQL

`AddInteractiveReportGraphQL` and `MapInteractiveReportGraphQL` add a query-only endpoint that lists and runs saved reports. See the [GraphQL adapter guide](GRAPHQL.md).
