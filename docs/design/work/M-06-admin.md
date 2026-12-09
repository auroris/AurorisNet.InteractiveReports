# M-06 Administration page

**Wave 2. Depends on WP-01.**

## Goal

Render these components with Preact, with no change in behaviour.

## Owns

- `src/client/admin/element.js`, `src/client/admin/users.js`, and new files under `src/client/admin/`.
- `src/client/ir.css` (this component's rules), this component's tests in `tests/ui`, and `docs/EMBEDDING.md` if a `part` changes.

The administration page runs before M-01 and does not use `components/fields.js`. Keep the small controls it needs inside `src/client/admin/`.

The element class, its attributes and its lifecycle stay; only what it renders moves to Preact.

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
