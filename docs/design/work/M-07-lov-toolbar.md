# M-07 List-of-values dialog, toolbar, and removal of `parts.js`

**Migration wave M3. Depends on M-02, M-03, M-04, M-05.**

## Goal

Render these components with Preact, with no change in behaviour.

## Owns

- `src/client/report/lov.js` (`lovDialog`, `filterByLovDialog`), `src/client/report/skeleton.js`, `src/client/report/search.js`, and deletion of `src/client/report/dialogs/parts.js` once nothing imports it.
- `src/client/report/components/fields.js`, only to add a component the dialogs here need and M-01 missed.

`valueFilterExpression` in `lov.js` is logic; leave it as it is. Menus opened from the toolbar keep using `core/menu.js`.

## Rules for every migration

- Keep the exported function names and signatures. Mount the Preact tree inside them with `mount` from `core/preact-mount.js`.
- Keep roles, accessible names, classes, `part` attributes, focus behaviour and keyboard behaviour.
- Every existing unit and end-to-end test passes **without edits**.
- No new strings, styles, options or features. If one is needed, stop and report it.
- Delete the `el()` code you replace in the same change.

## Done when

`npm test` and `npm run test:e2e` pass with no edited test.
