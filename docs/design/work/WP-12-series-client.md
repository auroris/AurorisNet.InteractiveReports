# WP-12 Metrics, series, stacking and donut in the view

**Wave 6. Depends on WP-09 and WP-10.**

## Goal

The builder offers several values, a series column, stacking and Donut, and the chart view draws them.

## Spec

[Specification, section 1, Rendering](../VISUALIZATIONS.md#rendering) and the field-by-type table for bar, line, area and pie.

## Owns

- `src/client/report/builder/chart-fields.js`, `draft.js`, `gallery.js` (the Donut entry)
- `src/client/report/state.js`: `pruneRetiredChartOutputs` handles metric ids.
- `src/client/report/render/chart-view.js`: resolve columns by role; group by label and series with a `Map`; the data table forms.
- `src/client/chart/render.js`: several datasets, legend, line dash patterns, stacking, `cutout` for donut.
- `src/client/chart/theme.js`: only if dash patterns need a helper.
- `src/client/locales/en.js`, `fr-CA.js`: `builder.*` and `chart.*` keys.
- `src/client/ir.css`: only if the legend needs it.
- `tests/ui/ir-chart.test.js`, `tests/ui/ir-builder-draft.test.js` (new cases), `tests/ui/e2e/builder.spec.js` (a series chart)
- `docs/USER-GUIDE.md`: the Chart section.

## Build

1. Series colours by sorted series value; dash patterns by the same index on line charts.
2. Switching from one value to two writes `values`; back to one writes `value`/`fn`.
3. Tests: series grouping with rows in a shuffled order; colour stability when a filter removes a series; a legacy chart edited with one value keeps its labels and formats; the data table for each form.

## Do not add

- Percent stacking, a series limit setting in the client, or legend configuration.

## Done when

`npm test` and `npm run test:e2e` pass.
