# Work plan: visualizations, Preact and report parameters

This folder turns the [visualization specification](../VISUALIZATIONS.md) and [report parameters specification](../PARAMETERS.md) into work packages that independent workers can implement. Each worker receives [RULES.md](RULES.md), its own brief, and the corresponding specification. Reviewers receive [REVIEW.md](REVIEW.md), the brief, and the diff.

The project keeps no backward compatibility. Old report documents, old configured files and older servers are not supported, and no package writes migrations or fallbacks.

## How to run it

1. Run the packages wave by wave. Packages in the same wave touch different files and may run in parallel. A wave starts only after every package it depends on has merged.
2. Give each worker one brief. Do not combine briefs: each is sized to be reviewed on its own.
3. After a package is implemented, run the review in [REVIEW.md](REVIEW.md). Merge only when every reviewer's blocking findings are fixed.
4. Within a wave, merge in any order; the later package rebases. `ir.css` and the locale files may need a trivial merge, because packages edit separate blocks of them.

If a worker reports that it needed a file it does not own, stop and decide before running more packages. Do not let workers resolve ownership among themselves.

## Waves

Feature packages (WP) and Preact migrations (M) run side by side. Each wave pairs packages whose owned files do not overlap.

| Wave | Packages | Notes |
|---|---|---|
| 1 | [WP-01 Preact foundation and isolation gates](WP-01-preact-foundation.md), [WP-02 `DATE_TRUNC` week and quarter](WP-02-date-trunc.md), [WP-03 Calendar engine](WP-03-calendar-engine.md) | Client build, expression engine, and calendar engine are disjoint. |
| 2 | [WP-04 Calendar surfaces](WP-04-calendar-surfaces.md), [WP-05 Calendar view](WP-05-calendar-view.md), [M-06 Administration page](M-06-admin.md) | WP-05 is the first Preact UI. |
| 3 | [WP-06 Chart bucket engine](WP-06-chart-bucket-engine.md), [WP-07 Preview setting](WP-07-preview-setting.md), [M-01 Shared dialog field components](M-01-field-components.md) | |
| 4 | [WP-08 Chart metrics move to `values`](WP-08-chart-values-format.md), [M-02 Column dialogs](M-02-column-dialogs.md), [M-03 Filter, computed column and highlight dialogs](M-03-rule-dialogs.md), [M-05 Chips and pager](M-05-chips-pager.md) | WP-08 changes engine, client and tests in one step, so charts never break between merges. |
| 5 | [WP-09 Bucketing in the chart view](WP-09-bucketing-client.md), [WP-10 Chart metrics and series engine](WP-10-chart-series-engine.md) | |
| 6 | [WP-11 Visualization builder](WP-11-builder.md), [WP-12 Scatter, bubble and KPI engine](WP-12-scatter-kpi-engine.md) | |
| 7 | [WP-13 Metrics, series, stacking and donut in the view](WP-13-series-client.md), [M-04 Sort, break, aggregate, save, Group By and Pivot dialogs](M-04-grid-dialogs.md) | M-04 waits for WP-11, which rewrites `view.js`. |
| 8 | [WP-14 Scatter, bubble and KPI in the view](WP-14-scatter-kpi-client.md), [M-07 List-of-values dialog, toolbar, and removal of `parts.js`](M-07-lov-toolbar.md) | |
| 9 | [M-08 Grid renderer](M-08-grid.md) | Last migration; has a performance check. |
| 10 | [WP-15 Screenshots and documentation pass](WP-15-docs.md) | After the grid, so screenshots show the final markup. |
| 11 | [WP-16 Report parameters engine](WP-16-parameters-engine.md) | Parameter binding, schema payload and demo engine. |
| 12 | [WP-17 Parameter bar](WP-17-parameter-bar.md) | Apply, Reset and period presets. |
| 13 | [WP-18 Shared parameters and download-only](WP-18-shared-parameters.md) | Followers share the source report's parameters and cutoff. |
| 14 | [WP-19 Parameter seconds, Oracle session zone and documentation](WP-19-parameter-seconds.md) | Epoch-second bindings for cross-database arithmetic. Release 1.1.0 after this wave. |

Each brief's first line repeats its wave and dependencies.

## Shared files and their owners

These files are edited by more than one package, in this order. A worker that is not the current owner must not edit them.

| File | Packages, in order |
|---|---|
| `src/InteractiveReport.Core/Model/ReportState.cs` | WP-03, WP-06, WP-08, WP-10, WP-12, WP-16 |
| `src/InteractiveReport.Core/Model/ReportDefinition.cs`, `src/InteractiveReport.AspNetCore/ConfigurationReportDefinitionStore.cs`, `src/InteractiveReport.AspNetCore/InteractiveReportApiModels.cs` | WP-03, WP-07, WP-10, WP-16 |
| `src/InteractiveReport.AspNetCore/InteractiveReportServer.cs` | WP-03, WP-04, WP-07, WP-10, WP-16 |
| `src/InteractiveReport.Core/Validation/ReportStateResolver.cs`, `StateStructureValidator.cs` | WP-03, WP-06, WP-08, WP-10, WP-12, WP-16 |
| `src/InteractiveReport.Core/Validation/ShapeBindingRules.cs` | WP-06, WP-08, WP-10, WP-12 |
| `src/InteractiveReport.Core/Composition/ComposableSqlPlanner.cs` | WP-06, WP-08, WP-10, WP-12 |
| `src/InteractiveReport.Core/Composition/ComposableTerminalQueryComposer.cs`, `src/InteractiveReport.Core/Execution/ReportExecutor.cs` | WP-03, WP-04, WP-08, WP-10, WP-12 |
| `src/InteractiveReport.Client.FileDownload/*Presentation.cs` | WP-04, WP-08, WP-10, WP-12 |
| `schemas/report-document.schema.json` | WP-03, WP-06, WP-08, WP-10, WP-12, WP-16 |
| `src/browser-server/compiler.js`, `presentation.js` | WP-03, WP-04, WP-06, WP-08, WP-10, WP-12 |
| `src/browser-server/executor.js` | WP-03, WP-04, WP-06, WP-08, WP-10, WP-12, WP-16 |
| `src/browser-server/schema.js` | WP-03, WP-07, WP-08, WP-10, WP-16 |
| `src/browser-server/saved-reports.js` | WP-04, WP-16 |
| `src/client/core/dom.js` | WP-01, WP-05 |
| `src/client/report/state.js` | WP-05, WP-08, WP-11, WP-17, WP-18 |
| `src/client/report/element.js` | WP-05, WP-11, WP-14, WP-17, WP-18 |
| `src/client/report/skeleton.js` | WP-05, WP-11, M-07, WP-17, WP-18 |
| `src/client/report/render/chips.js` | WP-05, M-05 |
| `src/client/report/dialogs/view.js` | WP-08, WP-09, WP-11, M-04 |
| `src/client/report/render/chart-view.js` | WP-08, WP-09, WP-13, WP-14 |
| `src/client/chart/render.js` | WP-13, WP-14 |
| `src/client/report/components/fields.js` | WP-05, M-01, WP-11 |
| `src/client/report/builder/*` | WP-11, WP-13, WP-14 |
| `tests/ui/e2e/host-isolation.spec.js` | WP-01, WP-05, WP-11 |
| `tests/ui/ir-chart.test.js` | WP-08, WP-09, WP-13, WP-14 |
| `src/client/locales/en.js`, `fr-CA.js` | every feature package, each in its own namespace block; migrations add none |
| `src/client/ir.css` | Packages own the shared rules their briefs name. Private Preact styles belong in the component folder, even when the brief lists a block in this file. |
| Component `*.module.css` and its export in `src/client/styles.js` | Each package owns the private styles for the components it adds or migrates. |
| `docs/USER-GUIDE.md` | each package edits only the section its brief names |
| `docs/API.md` | WP-03, WP-04, WP-07, WP-08, WP-10, WP-16 |
| `docs/EMBEDDING.md` | WP-05, WP-11, any migration that changes a `part`, WP-17, WP-18, WP-19 |

## Definition of done for every package

- `npm test` and `dotnet test` pass. Client packages and WP-08 also pass `npm run test:e2e`.
- The browser-server matches the C# engine for every case the package adds.
- Both locales have every new string.
- The user guide section the brief names is updated, in the guide's existing voice.
- The diff touches only the files the brief owns.
