# WP-10 Visualization builder

**Wave 5. Depends on WP-06, WP-07 and WP-08.**

## Goal

One Preact dialog replaces `chartDialog` and the interim calendar dialog: a gallery, adaptive fields, and the preview. It covers the chart features that exist at this point (bar, column, line, area, pie, buckets) and the calendar.

## Spec

[Specification, section 3](../VISUALIZATIONS.md#3-visualization-builder). Gallery entries in this package: Bar, Column, Line, Area, Pie, and Calendar. WP-12 and WP-13 add the others.

## Owns

- `src/client/report/dialogs/view.js`: remove `chartDialog`; `openViewDialog` opens the builder for chart and calendar. Group By and Pivot dialogs stay as they are.
- `src/client/report/builder/builder.js` (new): the dialog.
- `src/client/report/builder/gallery.js` (new): the gallery, driven by one array constant of entries (`{ id, labelKey, icon, available(w, columns) }`). Later packages add entries to this array.
- `src/client/report/builder/chart-fields.js` (new): the chart fields.
- `src/client/report/builder/draft.js` (new): pure functions: draft from a composable, composable from a draft, carrying values across type switches, required-field check, and matching validation paths to fields.
- `src/client/report/calendar/fields.js`: delete `calendarDialog`; keep `CalendarFields`.
- `src/client/report/components/fields.js`: add only what the builder needs.
- `src/client/report/state.js`: export the table id `createView` would allocate, so the preview draft uses it.
- `src/client/report/element.js`: a preview query path that dispatches `ir-before-query` with `source: "preview"`, honours cancellation and rewrites like `performQuery`, uses its own `AbortController`, and never adopts the result.
- `src/client/core/api.js`: keep the failure's validation map on the thrown error.
- `src/client/report/skeleton.js`: Chart and Calendar buttons open the builder.
- `src/client/locales/en.js`, `fr-CA.js`: a `builder.*` block.
- `src/client/ir.css`: one builder block.
- `tests/ui/ir-builder-draft.test.js`, `tests/ui/ir-builder.test.js`, `tests/ui/e2e/builder.spec.js` (new); `tests/ui/e2e/host-isolation.spec.js` (add builder steps); existing chart-dialog tests updated only where they open the dialog, never where they check results.
- `docs/USER-GUIDE.md`: the Chart and Calendar sections' description of the dialog. `docs/EMBEDDING.md`: `source: "preview"` on `ir-before-query`.

## Build

1. The preview reads `visualizationPreview` from the schema payload. `"manual"` shows a Preview button.
2. A one-metric chart is written with `value`/`fn`, exactly as today, so its output names do not change.
3. Tests: `draft.js` for every type switch and path match; element tests for debounce, abort, `ir-before-query` with `source: "preview"` (cancel and rewrite), no adoption, and error-path marking; an e2e test that builds a bucketed line chart and a calendar through the gallery and saves; the isolation spec with the builder.

## Do not add

- Gallery entries for Donut, Scatter, Bubble or KPI tiles.
- A field registry, a schema-driven form, or a generic dialog framework. Each type's fields are written out.
- Preview caching, a preview size setting, or an element attribute.

## Done when

`npm test` and `npm run test:e2e` pass, including the isolation spec with the builder steps, and every existing chart test that checks results passes unedited.
