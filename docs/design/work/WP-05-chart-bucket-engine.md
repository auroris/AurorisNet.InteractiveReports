# WP-05 Chart bucket engine

**Wave 3. Depends on WP-02 and WP-04.**

## Goal

The `chart` composable accepts `bucket` and `weekStart`, and groups a date label by the bucket, in C# and in the demo engine.

## Spec

[Specification, section 1](../VISUALIZATIONS.md#1-chart-composable): the `bucket` and `weekStart` rows and their binding rules. [Section 2](../VISUALIZATIONS.md#2-date-bucketing): SQL and time zones.

## Owns

- `src/InteractiveReport.Core/Model/ReportState.cs`: `Bucket`. `WeekStart` already exists from WP-03; reuse it.
- `src/InteractiveReport.Core/Validation/ShapeBindingRules.cs` (`BindChart`), `StateStructureValidator.cs`, `ReportStateResolver.cs`
- `src/InteractiveReport.Core/Planning/CanonicalTableSpec.cs`, `CanonicalTableNormalizer.cs`
- `src/InteractiveReport.Core/Composition/ComposableSqlPlanner.cs` (`Chart`, `MedianChart`)
- `schemas/report-document.schema.json`
- `src/browser-server/compiler.js`
- Tests in `tests/InteractiveReport.Core.Tests`, `tests/InteractiveReport.Live.Tests`, `tests/browser-server`

## Build

1. Bind `bucket` (requires a `date` label) and `weekStart` (requires `bucket: "week"`), with document-path errors.
2. In the planner, lower the bucket as an internal computed column beneath the chart's grouping, using `EmitDateBucket` from WP-02. The label output keeps the label column's name, label and type, so existing per-view labels and formats on it stay attached.
3. With no `sort` given, a bucketed chart sorts by label ascending.
4. Mirror in `compiler.js`.
5. Tests: golden SQL per dialect for each unit and both week starts, including the median path; a bucketed chart whose label has a per-view format keeps it; binding errors; live tests over naive types, `datetimeoffset` (SQL Server), `timestamptz` (PostgreSQL) and `TIMESTAMP WITH TIME ZONE` (Oracle), with a Sunday, a quarter boundary and a year turn; browser-server parity; round trip of `bucket` through `ReportStateResolver`.

## Do not add

- Gap filling or label formatting on the server. The client does both (WP-08).
- Buckets on Group By, Pivot or anything but a chart label.
- Any client code.

## Done when

`dotnet test` and `npm test` pass; live tests pass on every database you can reach, and you name the ones you could not.
