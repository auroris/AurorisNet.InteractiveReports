# Work plan: visualizations and Preact

This folder turns [the visualization specification](../VISUALIZATIONS.md) into work packages that independent workers can implement. Each worker receives three things: [RULES.md](RULES.md), its own brief, and the specification. Reviewers receive [REVIEW.md](REVIEW.md), the brief, and the diff.

## How to run it

1. Run the packages wave by wave. Packages in the same wave touch different files and may run in parallel. A wave starts only after every package it depends on has merged.
2. Give each worker one brief. Do not combine briefs: each is sized to be reviewed on its own.
3. After a package is implemented, run the review in [REVIEW.md](REVIEW.md). Merge only when every reviewer's blocking findings are fixed.
4. Merge in the order the table lists. When two packages of one wave are done, merge either first; the second rebases.

If a worker reports that it needed a file it does not own, stop and decide before running more packages. Do not let workers resolve ownership among themselves.

## Feature track

| Wave | Package | Depends on | Runs beside |
|---|---|---|---|
| 1 | [WP-01 Preact foundation and isolation gates](WP-01-preact-foundation.md) | none | WP-02, WP-03 |
| 1 | [WP-02 `DATE_TRUNC` week and quarter](WP-02-date-trunc.md) | none | WP-01, WP-03 |
| 1 | [WP-03 Calendar engine](WP-03-calendar-engine.md) | none | WP-01, WP-02 |
| 2 | [WP-04 Calendar surfaces: saving, downloads, lists of values](WP-04-calendar-surfaces.md) | WP-03 | WP-06 |
| 2 | [WP-06 Calendar view](WP-06-calendar-view.md) | WP-01, WP-03 | WP-04 |
| 3 | [WP-05 Chart bucket engine](WP-05-chart-bucket-engine.md) | WP-02, WP-04 | WP-07 |
| 3 | [WP-07 Preview setting](WP-07-preview-setting.md) | WP-04 | WP-05 |
| 4 | [WP-08 Bucketing in the chart view](WP-08-bucketing-client.md) | WP-05, WP-06 | WP-09 |
| 4 | [WP-09 Chart metrics and series engine](WP-09-chart-series-engine.md) | WP-05, WP-07 | WP-08 |
| 5 | [WP-10 Visualization builder](WP-10-builder.md) | WP-06, WP-07, WP-08 | WP-11 |
| 5 | [WP-11 Scatter, bubble and KPI engine](WP-11-scatter-kpi-engine.md) | WP-09 | WP-10 |
| 6 | [WP-12 Metrics, series, stacking and donut in the view](WP-12-series-client.md) | WP-09, WP-10 | none |
| 7 | [WP-13 Scatter, bubble and KPI in the view](WP-13-scatter-kpi-client.md) | WP-11, WP-12 | none |
| 8 | [WP-14 Screenshots and documentation pass](WP-14-docs.md) | WP-13 | none |

Most waves pair server work with client work, because the C# engine and browser-server on one side and the client on the other are disjoint sets of files. Two server packages share a wave only when their owned files do not overlap, as WP-02 and WP-03, and WP-05 and WP-07, do.

## Preact migration track

Start this track only after WP-06 and WP-10 have merged **and** the calendar and builder have been tried in at least one real host page. Each migration changes how a component is built, not what it does.

| Wave | Package | Depends on | Runs beside |
|---|---|---|---|
| M1 | [M-01 Shared dialog field components](M-01-field-components.md) | WP-13 | M-06 |
| M2 | [M-02 Column dialogs](M-02-column-dialogs.md) | M-01 | M-03, M-04, M-05, M-06 |
| M2 | [M-03 Filter, computed column and highlight dialogs](M-03-rule-dialogs.md) | M-01 | M-02, M-04, M-05, M-06 |
| M2 | [M-04 Sort, break, aggregate, save, Group By and Pivot dialogs](M-04-grid-dialogs.md) | M-01 | M-02, M-03, M-05, M-06 |
| M2 | [M-05 Chips and pager](M-05-chips-pager.md) | M-01 | M-02, M-03, M-04, M-06 |
| M1–M2 | [M-06 Administration page](M-06-admin.md) | WP-13 | any M1 or M2 package |
| M3 | [M-07 List-of-values dialog, toolbar, and removal of `parts.js`](M-07-lov-toolbar.md) | M-02, M-03, M-04, M-05 | none |
| M4 | [M-08 Grid renderer](M-08-grid.md) | M-07 | none |

Migrations do not change strings or styles. A migration that needs a new locale key or a CSS change stops and reports it.

## Shared files and their owners

These files are edited by more than one package. The waves above never put two of their owners in the same wave. A worker that is not the current owner must not edit them.

| File | Packages, in order |
|---|---|
| `src/InteractiveReport.Core/Model/ReportState.cs` | WP-03, WP-05, WP-09, WP-11 |
| `src/InteractiveReport.Core/Model/ReportDefinition.cs`, `src/InteractiveReport.AspNetCore/ConfigurationReportDefinitionStore.cs`, `src/InteractiveReport.AspNetCore/InteractiveReportApiModels.cs` | WP-03, WP-07, WP-09 |
| `src/InteractiveReport.Core/Validation/ReportStateResolver.cs` | WP-03, WP-05, WP-09, WP-11 |
| `src/InteractiveReport.Core/Validation/StateStructureValidator.cs` | WP-03, WP-05, WP-09, WP-11 |
| `src/InteractiveReport.Core/Validation/ShapeBindingRules.cs` | WP-05, WP-09, WP-11 |
| `src/InteractiveReport.Core/Composition/ComposableTerminalQueryComposer.cs` | WP-03, WP-09, WP-11 |
| `src/InteractiveReport.Core/Execution/ReportExecutor.cs` | WP-03, WP-09, WP-11 |
| `src/InteractiveReport.AspNetCore/InteractiveReportServer.cs` | WP-03, WP-04, WP-07, WP-09 |
| `schemas/report-document.schema.json` | WP-03, WP-05, WP-09, WP-11 |
| `src/browser-server/compiler.js`, `executor.js` | WP-03, WP-05, WP-09, WP-11 |
| `src/browser-server/schema.js` | WP-03, WP-07, WP-09 |
| `src/client/report/state.js` | WP-06, WP-10, WP-12 |
| `src/client/report/element.js` | WP-06, WP-10, WP-13 |
| `src/client/report/render/chart-view.js` | WP-08, WP-12, WP-13 |
| `src/client/chart/render.js` | WP-12, WP-13 |
| `src/client/report/dialogs/view.js` | WP-08, WP-10, M-04 |
| `src/client/core/dom.js` | WP-01, WP-06 |
| `src/client/report/components/fields.js` | WP-06, WP-10, M-01, then any migration that needs one more component |
| `tests/ui/e2e/host-isolation.spec.js` | WP-01, WP-06, WP-10 |
| `src/client/locales/en.js`, `fr-CA.js` | every client package; new keys go in that package's own namespace block |
| `src/client/ir.css` | WP-06, WP-10, WP-12, WP-13, migrations |
| `docs/USER-GUIDE.md` | each feature package edits only its own section |
| `docs/API.md` | WP-03, WP-04, WP-07, WP-09 |

## Definition of done for every package

- `npm test` and `dotnet test` pass. Client packages also pass `npm run test:e2e`.
- The browser-server matches the C# engine for every case the package adds.
- Both locales have every new string.
- The user guide section the brief names is updated, in the guide's existing voice.
- The diff touches only the files the brief owns.
