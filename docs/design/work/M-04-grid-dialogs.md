# M-04 Sort, break, aggregate, save, Group By and Pivot dialogs

**Wave 7. Depends on M-01 and WP-11.**

## Goal

Render these components with Preact, with no change in behaviour.

## Owns

- `src/client/report/dialogs/grid.js`, `src/client/report/dialogs/save.js`, and `groupByDialog` and `pivotDialog` in `src/client/report/dialogs/view.js`.
- `src/client/ir.css` (this component's rules), this component's tests in `tests/ui`, and `docs/EMBEDDING.md` if a `part` changes.

If a field component that M-01 should have provided is missing, stop and report it; do not add it to `components/fields.js` yourself.

## Rules for every migration

- Keep the exported function names and signatures. Mount the Preact tree inside them with `mount` from `core/preact-mount.js`.
- Keep behaviour, roles, accessible names, focus behaviour and keyboard behaviour.
- You may change markup and classes where Preact makes that simpler. Edit `ir.css` only in the rules for this component's own classes. Document a changed `part` attribute in `docs/EMBEDDING.md` in the same change.
- You may update this component's unit tests in `tests/ui` to the new markup. Do not change what they check about behaviour.
- End-to-end tests pass **without edits**. They find elements by role and name, so a failure means behaviour changed.
- No new strings, options or features. If one is needed, stop and report it.
- Delete the `el()` code you replace in the same change.

## Done when

`npm test` and `npm run test:e2e` pass, with no edited end-to-end test.
