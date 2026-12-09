# WP-03 Calendar engine

**Wave 1. Depends on nothing.**

## Goal

The engine accepts a `calendar` composable and a `range` request field, and returns the rows of a calendar view, in C# and in the demo engine. Saving, downloads and lists of values are WP-04.

## Spec

[Specification, section 4](../VISUALIZATIONS.md#4-event-calendar): Composable, Query, and The `range` request field, except the bullets on saving, downloads and the list-of-values route.

## Owns

- `src/InteractiveReport.Core/Model/ReportState.cs`: on `TableComposable`, `Start`, `End`, `Title`, `Category`, `Layout`, `WeekStart`; on `ReportState`, `Range` of a new class `DateRange { From, To }`.
- `src/InteractiveReport.Core/Model/ReportDefinition.cs`: `MaxCalendarEvents`, default 2000.
- `src/InteractiveReport.Core/Model/ReportFeatures.cs`: `Calendar = "calendar"`, added to `All`.
- `src/InteractiveReport.Core/Validation/StateStructureValidator.cs`, `ReportStateResolver.cs`, `CanonicalLocalResultBinder.cs`, `ColumnBindingRules.cs`
- `src/InteractiveReport.Core/Planning/CanonicalTableSpec.cs`, `CanonicalTableNormalizer.cs`
- `src/InteractiveReport.Core/Execution/ComposableTableCompiler.cs`, `ReportExecutor.cs`
- `src/InteractiveReport.Core/Composition/ComposableTerminalQueryComposer.cs`, `TerminalExecutionBundleBuilder.cs`
- `src/InteractiveReport.AspNetCore/ConfigurationReportDefinitionStore.cs`: bounds 1 to 10000, with the existing `maxChartPoints` check as the model.
- `src/InteractiveReport.AspNetCore/InteractiveReportApiModels.cs`, `InteractiveReportServer.cs`: `maxCalendarEvents` in the schema payload, beside `maxChartPoints`.
- `schemas/report-document.schema.json`
- `src/browser-server/compiler.js`, `executor.js`, `schema.js`
- `docs/API.md` (the setting, the feature token, the composable and `range`), `docs/ARCHITECTURE.md` (the operation-order block gains "calendar" in the local step)
- Tests in `tests/InteractiveReport.Core.Tests`, `tests/InteractiveReport.Live.Tests`, `tests/browser-server`

## Build

1. Bind the composable as a local presentation instruction in `CanonicalLocalResultBinder`, next to select and sort. Apply every rule in the spec's field table, with document-path errors. Reject `select`, `sort`, `break`, `aggregate` and `highlight` on a table that has a calendar, and a calendar on a table with a shape.
2. Projection, order, null-start exclusion and the edit-link columns follow the spec. Reuse the existing edit-link projection for tables without a shape.
3. Replace the boolean chart-terminal flag in `ComposableTerminalQueryComposer` and `ReportExecutor` with a cap and an overflow policy (`Fail` or `Truncate`). Charts keep `Fail` with their current message. Calendars use `MaxCalendarEvents` and `Truncate`, returning the capped rows and the true `TotalRows`.
4. Validate `range`: both dates `YYYY-MM-DD`, `From` earlier than `To`, span at most 400 days, errors at `range.from` and `range.to`. Add the predicate from the spec after filters and search. Bind both bounds as typed date parameters through the same path the expression language uses for `TO_DATE` literals.
5. When the active table has no calendar, ignore `range` and leave it out of the returned document.
6. Mirror all of it in `src/browser-server`, with the same messages.
7. Tests: every binding error; golden SQL for the range predicate in each dialect, with and without `end`; a row with an end before its start at the edge of the range; truncation at the cap; a calendar table with a filter and a search over a column that is not projected; edit-link columns present; round trip of every new field through `ReportStateResolver`; live tests of the range predicate on each database; browser-server parity cases.

## Do not add

- A default range when `range` is absent. No range means no predicate.
- Highlights, sorting or paging on calendar tables.
- A `range` argument on GraphQL, a JS-side date library, or any client code.
- A new result member for truncation. `TotalRows` already carries it.

## Done when

- `dotnet test` and `npm test` pass; live tests pass on every database you can reach, and you name the ones you could not.
- A posted document with a calendar table and a range returns the expected rows from Workbench and from the demo engine.
