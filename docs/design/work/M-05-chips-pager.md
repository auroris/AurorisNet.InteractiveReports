# M-05 Chips and pager

**Migration wave M2. Depends on M-01.**

## Goal

Render these components with Preact, with no change in behaviour.

## Owns

- `src/client/report/render/chips.js` (`renderChips`), `src/client/report/render/pager.js` (`renderPager`).
- `src/client/report/components/fields.js`, only to add a component the dialogs here need and M-01 missed.

These re-render on every query. Mount once per container and re-render into it; do not unmount and remount on each query.

## Rules for every migration

- Keep the exported function names and signatures. Mount the Preact tree inside them with `mount` from `core/preact-mount.js`.
- Keep roles, accessible names, classes, `part` attributes, focus behaviour and keyboard behaviour.
- Every existing unit and end-to-end test passes **without edits**.
- No new strings, styles, options or features. If one is needed, stop and report it.
- Delete the `el()` code you replace in the same change.

## Done when

`npm test` and `npm run test:e2e` pass with no edited test.
