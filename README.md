# Interactive Reports

Oracle APEX-style interactive reports for ASP.NET Core (.NET 8+). Configure a `SELECT` query, and users can search, filter, sort, control-break, compute columns, highlight rows, group, pivot, build charts and KPI tiles, view events on a calendar, save views, and export CSV, Excel or HTML.

![MIT license](https://raw.githubusercontent.com/auroris/AurorisNet.Build/main/badges/license-mit.svg)
![.NET 8](https://raw.githubusercontent.com/auroris/AurorisNet.Build/main/badges/dotnet-8.svg)
![.NET 10](https://raw.githubusercontent.com/auroris/AurorisNet.Build/main/badges/dotnet-10.svg)
![Windows](https://raw.githubusercontent.com/auroris/AurorisNet.Build/main/badges/windows.svg)
![Linux](https://raw.githubusercontent.com/auroris/AurorisNet.Build/main/badges/linux.svg)
![Databases](https://raw.githubusercontent.com/auroris/AurorisNet.Build/main/badges/databases.svg)
[![Live demo](https://raw.githubusercontent.com/auroris/AurorisNet.Build/main/badges/demo.svg)](https://interactive-report.pages.dev/)

![Interactive report toolbar, settings chips, control break, highlight, computed column, and pager](docs/images/hero.png)

Try the [live demo](https://interactive-report.pages.dev/) (runs InteractiveReport.Core and SQLite in WebAssembly). Supports SQL Server, PostgreSQL, Oracle (11g+), and SQLite with one typed expression language and parameterized SQL. The browser UI (`<interactive-report>` web component, viewer page, admin page, EN/FR-CA text, built-in help) is embedded in the NuGet package—no front-end build needed.

## Install

Start with `AurorisNet.InteractiveReports` (pulls in `AspNetCore` and `Core` automatically) plus your database's ADO.NET driver:

```sh
dotnet add package AurorisNet.InteractiveReports
dotnet add package Microsoft.Data.Sqlite
```

Optional add-on packages (all share one version; namespaces are `InteractiveReport.*`):
- `AurorisNet.InteractiveReports.Client.FileDownload` — CSV, Excel and self-contained HTML downloads.
- `AurorisNet.InteractiveReports.Client.GraphQL` — query-only GraphQL endpoint for saved reports.

Configure a report in `appsettings.json`:

```json
{
  "ConnectionStrings": { "MainDb": "Data Source=reports.db" },
  "InteractiveReport": {
    "Reports": {
      "orders": {
        "dataSource": "MainDb",
        "provider": "sqlite",
        "sql": "SELECT ORDER_ID, CUSTOMER, AMOUNT, ORDER_DATE FROM ORDERS",
        "authorization": { "allowAnonymous": true }
      }
    }
  }
}
```

Register and map in `Program.cs`:

```csharp
using InteractiveReport.AspNetCore;
using InteractiveReport.Client.Json;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddInteractiveReports(builder.Configuration);
builder.Services.AddInteractiveReportJson();

var app = builder.Build();
app.MapInteractiveReportJson("/api/reports");
app.Run();
```

Open `/api/reports/orders/view`, or embed `<interactive-report report="orders"></interactive-report>` with `<script type="module" src="/api/reports/ui/ir.js"></script>`.

> [!WARNING]
> Report actions execute live SQL against the configured database. Point reports at a read replica or reporting database with a read-only account rather than your primary production database.

## Settings

Configured under the `InteractiveReport` section (validated at startup).

### InteractiveReport

- `SavedReports`: `DataSource`/`Provider` or `Connection`, `AutoCreate` (`true`), `TablePrefix`, `TableName` (`IR_SAVED_REPORTS`).
- `Administrators`, `AdministratorPolicy`, `IdentityClaim`, `WhoamiEnabled` (`false`), `ViewerPagesEnabled` (`true`).

### Report definitions

Each entry under `InteractiveReport:Reports:<name>` configures `sql` (trusted base `SELECT`, no trailing `ORDER BY`), `dataSource`/`provider` or `connection`, `authorization` (`allowAnonymous` defaults to `false`; optional ASP.NET Core `policy`), `contextParams`, `features`, `defaultState`, `maxRows` (`100000`), `maxExportRows` (the cap for downloads; `maxRows` when absent), `defaultPageSize` (`50`), `maxPageSize` (`1000`), `keyColumns`, `commandTimeoutSeconds` (`30`), `columns`, `editLink`, and `createLink`.

On SQLite, a calculated column counts as text until `columns.<NAME>.type` declares it a `number` or a `date`. See [Column types](docs/API.md#column-types).

Use `parameters` for reader-selected SQL values and `timeZone` for their civil dates. Chart settings include `maxChartPoints` (1,000), `maxChartSeries` (12) and `visualizationPreview` (`auto`). Calendar queries default to 2,000 events through `maxCalendarEvents`.

See [Integration API](docs/API.md#settings-and-defaults) and [Saved reports](docs/SAVED-REPORTS.md) for every setting and default.

## Accessible pages

The element works with a keyboard and a screen reader. The page supplies what it cannot know:

```html
<interactive-report report="orders" report-title="Open orders" lang="en"
  controls="search sort filter pagination download"></interactive-report>
```

- `report-title` gives the results table its name. An empty value uses the definition's `title`.
- `lang` is `en` or `fr-CA`. Without it, the element follows the page's own `lang`.
- `controls` lists the controls to show. Each one is a tab stop, so leave out those the readers do not need.

See [Embedding](docs/EMBEDDING.md#attributes-and-properties) for every attribute.

## Documentation

| Guide | Covers |
|---|---|
| [Getting started](docs/GETTING-STARTED.md) & [Samples](samples/Minimal/README.md) | First report, data sources, saved reports, [Windows Auth sample](samples/WindowsAuthentication/README.md) |
| [User guide](docs/USER-GUIDE.md) | Filters, pivots, charts, administration (same text as built-in `?` help). The [French guide](docs/USER-GUIDE.fr-CA.md) is one page for readers. |
| [Embedding](docs/EMBEDDING.md) | `<interactive-report>` attributes, JS API, events, theming, edit/create links |
| [Integration API](docs/API.md) & [Authorization](docs/AUTHORIZATION.md) | All settings, REST routes, policies, row restrictions |
| [Saved reports](docs/SAVED-REPORTS.md) & [GraphQL](docs/GRAPHQL.md) | Persistence, JSON report files, GraphQL adapter |
| [Architecture](docs/ARCHITECTURE.md), [Developing](docs/DEVELOPING.md), [Testing](docs/TESTING.md) | Pipeline, building, Workbench, Playwright & live-DB tests, releases |

## License

[MIT](LICENSE)
