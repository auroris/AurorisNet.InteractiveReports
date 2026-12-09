# WP-04 Calendar surfaces: saving, downloads, lists of values

**Wave 2. Depends on WP-03.**

## Goal

`range` never reaches storage, downloads never apply it, the list-of-values route ignores it, and a calendar table downloads as a table.

## Spec

[Specification, section 4, The `range` request field](../VISUALIZATIONS.md#the-range-request-field): the bullets on storage, downloads and the list-of-values route.

## Owns

- `src/InteractiveReport.AspNetCore/InteractiveReportServer.cs`: strip `range` on save and update.
- `src/InteractiveReport.AspNetCore/ConfiguredReportDocumentSynchronizer.cs`: strip `range` when synchronizing a configured file.
- `src/InteractiveReport.Core/Execution/ReportExecutor.cs`: the list-of-values path ignores `range`.
- `src/InteractiveReport.Client.FileDownload/CsvReportPresentation.cs`, `HtmlReportPresentation.cs`
- `src/browser-server/saved-reports.js`, `presentation.js`, `html.js`, and the list-of-values code in `executor.js`
- `docs/SAVED-REPORTS.md` (one sentence: the range is not stored), `docs/API.md` (downloads ignore the range)
- Tests in `tests/InteractiveReport.AspNetCore.Tests`, `tests/InteractiveReport.Core.Tests` (`HtmlReportPresentationTests.cs` and the CSV tests), `tests/browser-server`

## Build

1. Save and update remove `range` before the store sees the document. Loading a stored document that somehow has one also drops it.
2. Downloads run without a range, capped by `maxRows`, and write start, end, title and category with their labels and formats.
3. The list-of-values request for a calendar table ignores `range`.
4. Tests: save with a range then load, and the range is gone; a configured file with a range synchronizes without it; CSV and HTML of a calendar table over more rows than one range would hold; a category list of values unaffected by the range; browser-server parity for each.

## Do not add

- Any change to the calendar query itself, or to the client.
- Download options for the visible range only.

## Done when

`dotnet test` and `npm test` pass.
