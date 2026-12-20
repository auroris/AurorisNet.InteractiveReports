# Rules for every worker

Every worker receives this file and one brief. The brief says what to build. This file says how. Where they disagree, the brief wins.

## Scope

1. Build exactly what your brief lists, and nothing else. If something seems missing, stop and report it in your summary. Do not add it.
2. Edit only the files your brief lists under **Owns**. You may read any file. If you must change a file you do not own, stop and report why.
3. Do not rename, move, reformat or reorder existing code. Do not "clean up" code near your change. A reviewer rejects a diff with unrelated hunks.
4. Do not delete, skip or loosen existing tests. Rewrite one only where your brief says to. If an existing test fails after your change, your change is wrong unless the brief says that behaviour changes.

## Things you must not add

Unless your brief names them, do not add any of the following:

- Dependencies. The only new runtime package in the whole project is `preact`, added by WP-01. WP-01 also adds the test-only packages its brief names. No `@preact/signals`, `preact/compat`, `htm`, JSX, state libraries, date libraries (date-fns, dayjs, luxon), calendar or chart plugins, CSS frameworks, or test libraries.
- Abstractions: base classes, registries, factories, plugin systems, event buses, "engines", generic form or field builders, schema-driven renderers, dependency injection, wrapper layers over Preact or over `el()`.
- Configuration: new element attributes, definition settings, options, feature flags, theme tokens, events, or public JS methods.
- Defensive code for situations that cannot happen. The server validates documents; the client trusts the shapes the server returns.
- Backward compatibility: readers for old document forms, migrations, fallbacks, deprecation paths, or notes for older versions. The project does not support older versions; change fixtures, samples and docs to the new form instead.
- TypeScript, new build steps, new npm scripts, new folders, or new test frameworks.
- Comments that narrate the change ("added for WP-04"), TODOs, or commented-out code.

When in doubt, write the smaller, more literal version.

## Conventions to follow

- **Match the surrounding file.** Read two or three neighbouring functions first and copy their style: naming, error messages, JSDoc blocks on every function, and the `Invariant:` and `Protocol contract:` comment forms.
- **Localization.** Every user-visible string goes through `w.t(...)` with a key added to both `src/client/locales/en.js` and `src/client/locales/fr-CA.js`, in the existing block for that namespace. Month and weekday names come from `Intl.DateTimeFormat`, never from the locale files.
- **Server parity.** The static demo runs the C# engine itself, built from `samples/BrowserDemo`, so an engine change is written once. A change to a route or an error response has the same change in the demo's transport in `src/demo`, with the same error messages, and a test in `tests/demo`.
- **Four databases.** SQL changes work on SQL Server, PostgreSQL, Oracle (11g and later) and SQLite. Copy the pattern of the nearest existing dialect switch in `ExprFunctionEmitter.cs` or `ComposableSqlPlanner.cs`.
- **Documents are data.** Every new document field is a closed vocabulary or a column name resolved against the schema. User values become SQL parameters. Never interpolate a document value into SQL text.
- **Accessibility.** Keep every existing accessible name and role. New controls have labels, and keyboard behavior matches the existing dialogs and menus.

## Preact rules (WP-01 and later)

- Function components and hooks only (`preact`, `preact/hooks`). No class components, no context, no portals, no refs to other components' internals.
- Build elements with `h()` from `preact`. No JSX, no `.jsx` files, no build change: the node unit tests import `src/client` directly.
- Mount only with `mount(w, container, vnode)` from `src/client/core/preact-mount.js`, which WP-01 adds. Never call `render` from `preact` anywhere else.
- Text fields use `onInput`. `onChange` in Preact is the native commit event.
- Dynamic styles use object `style` props. Never build style strings. Never use `dangerouslySetInnerHTML` or `innerHTML`; for icons use the `Icon` component from `core/preact-mount.js`.
- Keep new and migrated private Preact styles in a co-located `*.module.css`. Export the map in `src/client/styles.js` and import it from `src/client/.generated/styles.js`. Each component owns its module and registry export. Keep shared controls, theme tokens and public parts in their existing locations.
- Put date arithmetic, layout calculation and other logic in plain functions, apart from components, so tests can call them directly.
- Render only into a container you created inside the shadow root, or the body element `openDialog` gives you. Never render into light DOM, never into a node that `el()` code also changes.
- Pass the report controller `w` as a prop. Read state from `w`; change state only through `w.apply(...)`, as the current code does.
- Keep `core/dialog.js`, `core/menu.js`, `core/popover.js` and `core/widget.js` as they are, except where WP-01 says otherwise. Preact components live inside those primitives; they do not replace them.

## Migrating an existing component

A migration changes how a component is built, not what it does.

- Behaviour, roles, accessible names, focus and keyboard behaviour stay the same.
- Markup and classes may change where Preact makes that simpler. Change `ir.css` only for that component's classes, and document a changed `part` attribute in `docs/EMBEDDING.md`.
- The component's own unit tests may be updated to new markup, still checking the same behaviour. End-to-end tests pass **without edits**.
- Keep each exported function's name and signature (for example `renderChips(w, container)`), and mount the Preact tree inside it, so callers such as `element.js` do not change.
- Delete the old `el()` implementation in the same change. Do not leave both.

## Before you finish

Run, from the repository root:

```sh
npm test
dotnet test
```

Also run `npm run test:e2e` when your brief changes the browser UI. Report the commands you ran and their pass and fail counts. If a command cannot run in your environment, say so; do not claim it passed.

Your summary lists: files changed, tests added, commands run with results, and anything you stopped on or left out.
