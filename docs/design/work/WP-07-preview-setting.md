# WP-07 Preview setting

**Wave 3. Depends on WP-04.**

## Goal

A definition setting, `visualizationPreview`, `"auto"` (default) or `"manual"`, delivered in the schema payload by both servers.

## Owns

- `src/InteractiveReport.Core/Model/ReportDefinition.cs`
- `src/InteractiveReport.AspNetCore/ConfigurationReportDefinitionStore.cs`: reject any other value at startup, with the existing message style.
- `src/InteractiveReport.AspNetCore/InteractiveReportApiModels.cs`, `InteractiveReportServer.cs`: the payload field.
- `src/browser-server/schema.js`
- `docs/API.md`: the setting in the report-definition list.
- Tests in `tests/InteractiveReport.AspNetCore.Tests` (`ConfigurationReportDefinitionStoreTests.cs` and the schema payload) and `tests/browser-server`

## Do not add

- An element attribute, an `"off"` value, or any client code. The builder reads the payload in WP-10.

## Done when

`dotnet test` and `npm test` pass.
