# WP-17 Parameter bar

**Wave 12. Depends on WP-16.**

## Goal

The element shows a parameter bar for a report with parameters, and runs the report only when the reader applies.

## Spec

[Parameters specification](../PARAMETERS.md), section 5.

## Owns

- `src/client/report/render/parameters.js` (new): the bar as a Preact component, with its period-preset arithmetic in plain exported functions.
- `src/client/report/skeleton.js`: a container for the bar above the toolbar.
- `src/client/report/element.js`: mount the bar after the schema loads.
- `src/client/report/state.js`: apply new parameters through `w.apply(...)`, clearing `asOf`.
- `src/client/locales/en.js`, `fr-CA.js`: a `parameters` block.
- `src/client/ir.css`: a block for the bar.
- `tests/ui/ir-parameters.test.js` (new): presets across year boundaries and quarters, Apply, Reset, validation, the changed-parameters status, and the cutoff line.
- `tests/ui/e2e/parameters.spec.js` (new): against the Workbench `ordersByPeriod` report.
- `docs/USER-GUIDE.md`: a **Report parameters** section.
- `docs/EMBEDDING.md`: the `parameters` part.

## Do not add

- Element attributes, events or JavaScript methods. WP-18 adds the attribute and event.
- Parameter chips, saved preset lists, presets beyond the three, or a date picker other than the native date input.
- Time zone arithmetic in the browser beyond formatting `asOf` with `Intl.DateTimeFormat`. Dates come from the payload's `today`.

## Done when

`npm test` and `npm run test:e2e` pass, and an element test shows that editing a field without Apply runs no query.
