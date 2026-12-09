# WP-05 Calendar view

**Wave 2. Depends on WP-01 and WP-03.** The first Preact code in the product.

## Goal

A Calendar toolbar button, a small dialog to configure the calendar, and the month, week and list layouts, sending `range` for the visible period.

## Spec

[Specification, section 4](../VISUALIZATIONS.md#4-event-calendar): Layouts, Appearance and safety, Keyboard and focus, Configuration, and the `weekStart` rule. [Section 5](../VISUALIZATIONS.md#5-preact) for Preact.

## Owns

- `src/client/report/state.js`: `modeOf` returns `"calendar"`; grid-mode detection excludes calendar tables; a function to create a calendar table from the creation base; `range` is never written by `serializeReportState` into a saved document.
- `src/client/report/element.js`: route calendar mode to the calendar view; send `range` with calendar queries; refetch on navigation.
- `src/client/report/skeleton.js`: Calendar view button after Chart, and a calendar container with `part="calendar-container"`.
- `src/client/report/schema.js`: the `calendar` control name.
- `src/client/report/render/chips.js`: a view chip for the calendar, like the chart's.
- `src/client/core/dom.js`: a `calendar` icon in the catalog.
- `src/client/report/components/fields.js` (new): `Field` (label and control) and `ColumnSelect`. M-01 and then WP-11 add to this file later.
- `src/client/report/calendar/layout.js` (new): pure functions only: week-start resolution, the visible range for a layout and an anchor date, the weeks of a month, multi-day segments split at week boundaries, and the hour layout of timed entries.
- `src/client/report/calendar/view.js` (new): the layout components.
- `src/client/report/calendar/fields.js` (new): `CalendarFields` and the interim `calendarDialog`.
- `src/client/locales/en.js`, `fr-CA.js`: a `calendar.*` block.
- `src/client/ir.css`: one calendar block, using existing tokens only.
- `tests/ui/ir-calendar-layout.test.js`, `tests/ui/ir-calendar.test.js`, `tests/ui/e2e/calendar.spec.js` (new); `tests/ui/e2e/host-isolation.spec.js` (add calendar steps).
- `docs/USER-GUIDE.md`: the views table row and a new Calendar section after Chart. `docs/EMBEDDING.md`: the new part name.

## Build

1. Dates: parse the server's date text with the existing parsing in `render/format.js`. All arithmetic in `layout.js` works on year, month and day integers, never on milliseconds.
2. The "+N more" popover uses `core/popover.js`.
3. Entries with an edit link use `substituteEditUrl` and the handlers in `render/edit-link.js`.
4. Category colours come from `--ir-chart-1` to `--ir-chart-8` by index, applied with object `style` props. The tint uses `color-mix()` in `ir.css`, not computed colour strings in JavaScript.
5. Navigation changes only the client's anchor date and layout, then runs a query. The anchor is not stored in the document. The layout choice is written to the composable's `layout` through `w.apply`.
6. Tests: unit tests for every function in `layout.js`, including a month starting on each weekday, both week starts, a multi-day entry crossing a week and a month, and the week-start fallback table; element tests for mode detection, range in the request and not in a save, truncation notice, and keyboard focus after Page Down; an e2e test that configures a calendar, navigates by keyboard, opens "+N more", and follows an edit link; the isolation spec using the calendar.

## Do not add

- A date picker, a mini-month, drag and drop, entry creation, tooltips beyond the `title` attribute.
- Public element properties, methods or events.
- New theme tokens or CSS custom properties.
- Persisting the visible period.

## Done when

`npm test` and `npm run test:e2e` pass, including the isolation spec with the calendar steps.
