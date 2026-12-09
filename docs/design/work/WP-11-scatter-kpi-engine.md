# WP-11 Scatter, bubble and KPI engine

**Wave 5. Depends on WP-09.**

## Goal

The `chart` composable accepts the `scatter`, `bubble` and `kpi` types, in C# and in the demo engine.

## Spec

[Specification, section 1](../VISUALIZATIONS.md#1-chart-composable), for `scatter`, `bubble` and `kpi`.

## Owns

The same engine files as WP-09, except `ReportDefinition.cs`, `ConfigurationReportDefinitionStore.cs`, `InteractiveReportApiModels.cs` and `InteractiveReportServer.cs`, which this package does not change. Tests in the same projects.

## Build

1. Binding: the field-by-type rows and rules for the three types. Without a label, scatter and bubble are one point per row with no aggregation; with a label, every metric aggregates and each label is a point. KPI has no label and one to eight aggregated metrics.
2. Planning: KPI is one aggregate row with no grouping. Each-row scatter and bubble project the measures.
3. Bubble sizes must not be negative.
4. Downloads write each form with labels and formats.
5. Tests for each binding error, each dialect's SQL, limits, downloads and browser-server parity.

## Do not add

- Targets or comparisons on KPI, regression lines, axis scales, or sampling.
- Any client code.

## Done when

`dotnet test` and `npm test` pass.
