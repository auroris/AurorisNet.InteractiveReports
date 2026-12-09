# M-06 Administration page

**Migration wave M1–M2. Depends on WP-13 and the go-ahead.**

## Goal

Render these components with Preact, with no change in behaviour.

## Owns

- `src/client/admin/element.js`, `src/client/admin/users.js`.
- `src/client/report/components/fields.js`, only to add a component the dialogs here need and M-01 missed.

The element class, its attributes and its lifecycle stay; only what it renders moves to Preact.

## Rules for every migration

- Keep the exported function names and signatures. Mount the Preact tree inside them with `mount` from `core/preact-mount.js`.
- Keep roles, accessible names, classes, `part` attributes, focus behaviour and keyboard behaviour.
- Every existing unit and end-to-end test passes **without edits**.
- No new strings, styles, options or features. If one is needed, stop and report it.
- Delete the `el()` code you replace in the same change.

## Done when

`npm test` and `npm run test:e2e` pass with no edited test.
