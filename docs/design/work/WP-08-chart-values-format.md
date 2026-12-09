# WP-08 Chart metrics move to `values`

**Wave 4. Depends on WP-05 and WP-06.**

## Goal

Replace the chart's `value` and `fn` with a `values` list of metric rules, in the engine, the demo engine, the client and every test, fixture and sample, in one change. After this package a chart still has exactly one metric; several metrics and series come in WP-10.

There is no backward compatibility. Documents with `value` or `fn` on a chart are rejected like any unknown field. Do not write a migration, a fallback, or a reader for the old form.

## Spec

[Specification, section 1](../VISUALIZATIONS.md#1-chart-composable): Fields (only removing `value` and `fn` and adding `values`), Metrics, Metric rules in `values`.

## Owns

- `src/InteractiveReport.Core/Model/ReportState.cs`: remove `Value` and `Fn` from `TableComposable`. `MetricRule.Col` and `MetricRule.Fn` become optional in the model.
- `src/InteractiveReport.Core/Validation/ShapeBindingRules.cs` (`BindChart`, and Group By and Pivot keep requiring `col` and `fn`), `StateStructureValidator.cs`, `ReportStateResolver.cs`
- `src/InteractiveReport.Core/Planning/CanonicalTableSpec.cs`, `CanonicalTableNormalizer.cs`, `BoundRelationPlanDebug.cs`, `ComposableSemantics.cs`
- `src/InteractiveReport.Core/Composition/ComposableSqlPlanner.cs`
- `src/InteractiveReport.Core/Execution/ReportResultColumns.cs` (`ForChart` names the metric by its id), `ReportExecutor.cs`
- `src/InteractiveReport.Client.FileDownload/CsvReportPresentation.cs`, `HtmlReportPresentation.cs`
- `schemas/report-document.schema.json`
- `src/browser-server/compiler.js`, `executor.js`, `presentation.js`, `html.js`, `schema.js`
- `src/client/report/dialogs/view.js` (`chartDialog` writes `values` with an id from `assignShapeMetricIds`), `src/client/report/render/chart-view.js` (`chartResultColumns`, `chartSummary`, the metric label), `src/client/report/state.js` (`chartOutputColumns` and `pruneRetiredChartOutputs` by metric id)
- `samples/Workbench/ReportDocuments/*.json` and any chart in `src/demo`
- Every test that builds a chart composable. Find them with:

  ```sh
  grep -rlE 'kind"?\s*[:=]\s*"[Cc]hart"|Kind = "chart"' tests src samples --include=*.cs --include=*.js --include=*.json
  ```

  At the time of writing that includes `tests/ui/ir-chart.test.js`, `ir-format.test.js`, `ir-state.test.js`, `tests/browser-server/server.test.js`, `tests/InteractiveReport.AspNetCore.Tests/GraphQLHttpTests.cs`, and the chart cases in `tests/InteractiveReport.Core.Tests` and `tests/InteractiveReport.Live.Tests`.
- `docs/USER-GUIDE.md`, `docs/API.md`, `docs/SAVED-REPORTS.md`: any example that shows a chart's `value` or `fn`.

## Build

1. Binding for a one-metric chart: exactly one entry in `values`; `col` absent only with `fn: "count"`; `fn` absent means each row's value, allowed when the column is a number; an unknown `col` is an error at its path. Group By and Pivot keep rejecting a metric without `col` or `fn`: add a test for each.
2. The chart's metric output column is the metric's id. Remove the `__count`, `v0` and `_metric` naming for charts.
3. Rewrite every test and fixture from the old form to `values`. Keep what each test asserts; change only how it builds the document and the output name it expects.
4. The user-visible dialog does not change: Function, Column, Row Count and Each Row work as before.

## Do not add

- Several metrics, `series`, `stack`, `hole` or any other new chart field. That is WP-10.
- Support for reading `value` or `fn`, a migration, or a compatibility note.
- Changes to Group By or Pivot behaviour.

## Done when

- `dotnet test`, `npm test` and `npm run test:e2e` pass.
- The grep above finds no chart built with `value` or `fn`.
- A Workbench chart can be created, saved and reloaded.
