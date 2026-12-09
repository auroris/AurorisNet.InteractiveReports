# M-01 Shared dialog field components

**Wave 3. Depends on WP-05.**

## Goal

Preact equivalents of every helper in `src/client/report/dialogs/parts.js`, in `src/client/report/components/fields.js`, so the dialog migrations can use them. No dialog changes yet. `Field` and `ColumnSelect` already exist from WP-05.

## Owns

- `src/client/report/components/fields.js`
- `tests/ui/ir-field-components.test.js` (new)

## Build

One component per helper in `parts.js` that `components/fields.js` does not already cover: direction and nulls selects, field group, colour picker, row list with add and remove, function select, aggregate rows, and the expression editor. Each offers the same labels, controls and behaviour as its `parts.js` counterpart; its markup may be simpler. Test each component's behaviour: values in, values out, add and remove rows, keyboard.

## Do not add

- Generic form state, validation frameworks, or components no dialog uses.
