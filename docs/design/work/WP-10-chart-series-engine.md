# WP-10 Chart metrics and series engine

**Wave 5. Depends on WP-07 and WP-08.**

## Goal

Bar, line, area and pie charts accept several metrics, a `series` column, `stack` and `hole`, and the engine resolves chart result columns by role.

## Spec

[Specification, section 1](../VISUALIZATIONS.md#1-chart-composable), for `bar`, `line`, `area` and `pie`. Scatter, bubble and KPI are WP-12.

## Owns

- `src/InteractiveReport.Core/Model/ReportState.cs`: `Series`, `Stack`, `Hole`.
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

1. Binding: every rule in the spec for these four types that WP-08 did not already add (2 to 8 metrics, `series`, `stack`, `hole`, the `sort` rule), with document-path errors.
2. `ValidChart` carries its roles (label, optional series, ordered metric outputs). Replace every positional lookup listed in the spec's Result columns section.
3. Planning: several metrics group by label like Group By with one dimension; a series groups by label and series. Output names are the metric ids.
4. Limits: the point message names label × series; count distinct series from the returned rows and fail above `MaxChartSeries`; stacked negatives fail like pie.
5. Downloads write the new result forms with labels and formats, resolved by role.
6. Tests: a metric's per-view label and format stay attached when a second metric is added; each binding error; golden SQL for several metrics and for a series in each dialect, including median; series ordering with a table-local sort; limits; round trip of every new field; browser-server parity.

## Do not add

- Scatter, bubble or KPI handling. That is WP-12.
- `stack: "percent"`, an "Other" series, a ranking query, or a series sort option.
- Any client code.

## Done when

`dotnet test` and `npm test` pass; live tests pass on every database you can reach, and you name the ones you could not.
