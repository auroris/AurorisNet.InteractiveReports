# M-08 Grid renderer

**Migration wave M4. Depends on M-07.**

## Goal

Render these components with Preact, with no change in behaviour.

## Owns

- `src/client/report/render/grid.js`, and `render/edit-link.js` and `render/column-renderers.js` only where the grid calls them.
- `src/client/report/components/fields.js`, only to add a component the dialogs here need and M-01 missed.

The grid can hold `maxPageSize` rows (up to 1,000 by default). Add an element test that renders 1,000 rows and records the time before and after the migration; the migrated grid may not be more than 20 % slower. Keep the control-break, aggregate and highlight output identical.

## Rules for every migration

- Keep the exported function names and signatures. Mount the Preact tree inside them with `mount` from `core/preact-mount.js`.
- Keep roles, accessible names, classes, `part` attributes, focus behaviour and keyboard behaviour.
- Every existing unit and end-to-end test passes **without edits**.
- No new strings, styles, options or features. If one is needed, stop and report it.
- Delete the `el()` code you replace in the same change.

## Done when

`npm test` and `npm run test:e2e` pass with no edited test.
