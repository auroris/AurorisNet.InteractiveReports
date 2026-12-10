# WP-16 Report parameters engine

**Wave 11. Depends on WP-15.**

## Goal

Definitions declare `parameters` and an optional `timeZone`. Documents carry `parameters` and `asOf`. Both servers validate them, bind them into the base SQL, echo them in the result, and describe them in the schema payload.

## Spec

[Parameters specification](../PARAMETERS.md), sections 1 to 4.

## Owns

- `src/InteractiveReport.Core/Model/ReportDefinition.cs`: `Parameters`, `TimeZone`, and one `ReportParameterSpec` class beside `ContextParamSpec`.
- `src/InteractiveReport.Core/Model/ReportState.cs`: `Parameters` and `AsOf`.
- `src/InteractiveReport.Core/Validation/StateStructureValidator.cs`, `ReportStateResolver.cs`: shape and value checks at the document path.
- `src/InteractiveReport.Core/Execution/ReportParameters.cs` (new): one static class that resolves defaults, validates values and returns the bind dictionary. No interface, no registration.
- `src/InteractiveReport.AspNetCore/ConfigurationReportDefinitionStore.cs`: startup validation.
- `src/InteractiveReport.AspNetCore/InteractiveReportServer.cs`: merge the parameter binds with the context parameters before calling the executor; echo resolved values in the result document; remove `asOf` in the save, update and import paths.
- `src/InteractiveReport.AspNetCore/InteractiveReportApiModels.cs`: the three schema payload fields.
- `schemas/report-document.schema.json`
- `src/browser-server/schema.js`, `executor.js`, `saved-reports.js`
- `samples/Workbench/appsettings.json`: one report, `ordersByPeriod`, over `ORDERS` with a `period` parameter on `ORDER_DATE` and a `text` parameter `region` with choices.
- `src/demo/index.html`: the same report in the demo's definitions.
- `docs/API.md`: a **Report parameters** section after **Context parameters**, and the payload fields.
- Tests in `tests/InteractiveReport.Core.Tests`, `tests/InteractiveReport.AspNetCore.Tests` and `tests/browser-server`.

## Build

1. Model and startup validation, with a test for each rejection the spec lists.
2. Value validation and default resolution, with a test for each rule in spec section 3.
3. Binding: expand each period to its four names; add `asOf`; keep only names `SqlCodeScanner.CodeSpans` finds in the base SQL. Tests on SQLite and SQL Server in the normal suite, and on PostgreSQL and Oracle where the existing live-database tests run.
4. Time zone: tests for a zone with daylight saving, at a spring-forward midnight and an autumn day, and for an end capped by `asOf`.
5. Result echo, schema payload, and `asOf` removed from saved, updated and imported reports.
6. The demo engine matches every case, with the same error messages.

## Do not add

- Any client code under `src/client`.
- Parameter values from the query string, SQL-backed choices, multi-select, or a resolver interface.
- Changes to the download presentations, the GraphQL adapter, or the context-parameter resolver.

## Done when

`dotnet test` and `npm test` pass, and the Workbench `ordersByPeriod` report runs with its defaults.
