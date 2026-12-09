# WP-13 Scatter, bubble and KPI in the view

**Wave 7. Depends on WP-11 and WP-12.**

## Goal

The builder offers Scatter, Bubble and KPI tiles, and the view draws them. KPI tiles render without loading the chart bundle.

## Owns

- `src/client/report/builder/gallery.js`, `chart-fields.js`, `draft.js`
- `src/client/report/render/chart-view.js`: scatter and bubble data and the data table.
- `src/client/report/render/kpi-view.js` (new): the KPI tiles component, as the spec describes.
- `src/client/report/element.js`: route a KPI chart to the tiles without loading `ir-chart.js`.
- `src/client/chart/render.js`: register `ScatterController` and `BubbleController`; linear x axis.
- `src/client/locales/en.js`, `fr-CA.js`, `src/client/ir.css`
- `tests/ui/ir-chart.test.js`, `tests/ui/ir-kpi.test.js` (new), `tests/ui/e2e/builder.spec.js`
- `docs/USER-GUIDE.md`: the Chart section.

## Do not add

- Targets, sparklines, trend arrows, comparison values, regression lines, or zoom.

## Done when

`npm test` and `npm run test:e2e` pass, and an element test shows a KPI report never requests `ir-chart.js`.
