# WP-02 `DATE_TRUNC` week and quarter

**Wave 1. Depends on nothing.**

## Goal

The expression language's `DATE_TRUNC` accepts `'WEEK'` (Monday) and `'QUARTER'` on all four databases and in the demo engine, through one internal helper that WP-06 reuses for chart buckets with either week start.

## Owns

- `src/InteractiveReport.Core/Expressions/ExprDateRules.cs`
- `src/InteractiveReport.Core/Expressions/ExprFunctionEmitter.cs`
- `src/InteractiveReport.Core/Expressions/ExpressionLanguageCatalog.cs`, only if it lists the units
- `src/browser-server/expressions/emitter.js`
- Tests in `tests/InteractiveReport.Core.Tests` (`ExprEmitterTests.cs`, `PortableExpressionConformanceTests.cs`, `LanguageCatalogTests.cs` as needed), the date-function tests in `tests/InteractiveReport.Live.Tests`, and `tests/browser-server/emitter.test.js`
- `docs/USER-GUIDE.md`: the `DATE_TRUNC` rows of the function table only.

## Build

1. `ExprDateRules.TruncUnit` accepts `WEEK` and `QUARTER`, and its error message lists all five units.
2. Add one internal static helper in `ExprFunctionEmitter.cs`, `EmitDateBucket`, that takes the dialect, the already-emitted SQL of the date operand, the unit (`DAY`, `WEEK`, `MONTH`, `QUARTER`, `YEAR`) and a week start (`Monday` or `Sunday`), and returns SQL text. Use the formulas in [the specification, section 2](../VISUALIZATIONS.md#sql) for week and quarter, and the existing `DATE_TRUNC` emission for day, month and year.
3. `DATE_TRUNC` emission calls the helper with Monday.
4. In `emitter.js`, add `WEEK` and `QUARTER` for SQLite with the same formulas, keeping that emitter's current output format for the existing units. Throw an `ExprError` on an unknown unit with the same message as Core, instead of falling back to day.
5. Tests: golden SQL for each dialect and unit; live tests on each database for a Sunday, a Monday, the last day of a quarter, and 31 December to 1 January, for both week starts through the helper and Monday through `DATE_TRUNC`; browser-server cases for the same dates and for an unknown unit.

## Do not add

- Other units (hour, minute, ISO year), a week-start argument to the expression language, or a new public function.
- Changes to the browser-server's output format for existing units.
- Any chart or bucket code. That is WP-06.

## Done when

- `dotnet test` and `npm test` pass.
- The live tests pass on every database you can reach. Name the ones you could not run.
- The user guide's `DATE_TRUNC` rows list the five units and say weeks start on Monday.
