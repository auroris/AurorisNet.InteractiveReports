# WP-09 Chart metrics and series engine

**Wave 4. Depends on WP-05 and WP-07.**

## Goal

The `chart` composable accepts `values`, `series`, `stack` and `hole` for bar, line, area and pie, resolves its result columns by role, and keeps legacy charts unchanged.

## Spec

[Specification, section 1](../VISUALIZATIONS.md#1-chart-composable), for `bar`, `line`, `area` and `pie`. Scatter, bubble and KPI are WP-11.

## Owns

- `src/InteractiveReport.Core/Model/ReportState.cs`: `Series`, `Stack`, `Hole`. `MetricRule.Col` and `MetricRule.Fn` become optional in the model; Group By and Pivot keep requiring them in binding.
- `src/InteractiveReport.Core/Model/ReportDefinition.cs`: `MaxChartSeries`, default 12.
- `src/InteractiveReport.AspNetCore/ConfigurationReportDefinitionStore.cs` (bounds 1 to 50), `InteractiveReportApiModels.cs`, `InteractiveReportServer.cs` (payload)
- `src/InteractiveReport.Core/Validation/ShapeBindingRules.cs`, `StateStructureValidator.cs`, `ReportStateResolver.cs`
- `src/InteractiveReport.Core/Planning/CanonicalTableSpec.cs`, `CanonicalTableNormalizer.cs`
- `src/InteractiveReport.Core/Composition/ComposableSqlPlanner.cs`, `ComposableTerminalQueryComposer.cs`
- `src/InteractiveReport.Core/Execution/ReportResultColumns.cs`, `ReportExecutor.cs`
- `src/InteractiveReport.Client.FileDownload/CsvReportPresentation.cs`, `HtmlReportPresentation.cs`
- `schemas/report-document.schema.json`
- `src/browser-server/compiler.js`, `executor.js`, `presentation.js`, `schema.js`
- `docs/API.md`: `maxChartSeries`.
- Tests in `tests/InteractiveReport.Core.Tests`, `tests/InteractiveReport.AspNetCore.Tests`, `tests/InteractiveReport.Live.Tests`, `tests/browser-server`

## Build

1. Binding: every rule in the spec for these four types, with document-path errors. An unknown chart metric column is an error. `{ fn: "count" }` without `col` counts rows. Group By and Pivot behave exactly as before: test a Group By metric without `fn` and without `col`.
2. `ValidChart` carries its roles (label, optional series, ordered metric outputs). Replace every positional lookup listed in the spec's Result columns section.
3. Planning: several metrics group by label like Group By with one dimension; a series groups by label and series. Output names are the metric ids for `values` and the legacy names for `value`/`fn`.
4. Limits: the point message names label × series; count distinct series from the returned rows and fail above `MaxChartSeries`; stacked negatives fail like pie.
5. Downloads write the new result forms with labels and formats, resolved by role.
6. Tests: a legacy one-metric chart with a per-view label and format on `v0` renders and downloads unchanged; each binding error; golden SQL for several metrics and for a series in each dialect, including median; series ordering with a table-local sort; limits; round trip of every new field; browser-server parity.

## Do not add

- Scatter, bubble or KPI handling. That is WP-11.
- `stack: "percent"`, an "Other" series, a ranking query, or a series sort option.
- Any client code.

## Done when

`dotnet test` and `npm test` pass; live tests pass on every database you can reach, and you name the ones you could not.
