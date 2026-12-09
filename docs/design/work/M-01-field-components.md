# M-01 Shared dialog field components

**Migration wave M1. Depends on WP-13 and on the go-ahead after the calendar and builder have been tried in a host page.**

## Goal

Preact equivalents of every helper in `src/client/report/dialogs/parts.js`, in `src/client/report/components/fields.js`, so the dialog migrations can use them. No dialog changes yet.

## Owns

- `src/client/report/components/fields.js`
- `tests/ui/ir-field-components.test.js` (new)

## Build

One component per helper in `parts.js` that `components/fields.js` does not already cover: direction and nulls selects, field group, colour picker, row list with add and remove, function select, aggregate rows, and the expression editor. Each renders the same DOM, classes and labels as its `parts.js` counterpart. Test each against the DOM its counterpart produces.

## Do not add

- Generic form state, validation frameworks, or components no dialog uses.
