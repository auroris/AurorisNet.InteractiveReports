# WP-08 Bucketing in the chart view

**Wave 4. Depends on WP-05 and WP-06.**

## Goal

Today's chart dialog offers "Group dates by" for a date label, and the chart view formats bucket labels and fills gaps.

## Spec

[Specification, section 2, Labels, gaps and sort](../VISUALIZATIONS.md#labels-gaps-and-sort).

## Owns

- `src/client/report/dialogs/view.js`: in `chartDialog` only, a "Group dates by" select (None, Day, Week, Month, Quarter, Year) shown when the label is a `date` column, and a "Week starts on" select shown for Week.
- `src/client/report/render/chart-buckets.js` (new): pure functions `formatBucketLabel(unit, dateText, locale)` and `fillBuckets(points, unit, weekStart, fn, maxPoints)`.
- `src/client/report/render/chart-view.js`: use both.
- `src/client/locales/en.js`, `fr-CA.js`: keys in the `chart.*` block.
- `tests/ui/ir-chart-buckets.test.js` (new), `tests/ui/ir-chart.test.js` (new cases only)
- `docs/USER-GUIDE.md`: the Chart field table.

## Build

1. `fillBuckets` steps by calendar units on year, month and day integers. It returns the input unchanged when the sort is not by label or when filling would exceed `maxPoints`, and says which, so the view can show its note.
2. Filled points use zero for `count`, `count_distinct` and `sum`, and `null` otherwise.
3. Tests: each unit and locale for labels; filling across a year end, a quarter, both week starts, and a daylight-saving change (run the test with `TZ` set to a zone that changes at midnight); the over-limit case.

## Do not add

- Preact. This dialog is replaced by WP-10; change it as little as possible.
- Server changes, or bucket formatting outside the chart view.

## Done when

`npm test` and `npm run test:e2e` pass.
