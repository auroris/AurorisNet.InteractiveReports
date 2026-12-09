# WP-01 Preact foundation and isolation gates

**Wave 1. Depends on nothing.**

## Goal

Add Preact as a private runtime, the one module that mounts it, and the tests that prove the component does not interfere with its host page. No user-visible change: nothing renders with Preact yet.

## Owns

- `package.json`, `package-lock.json`
- `src/client/core/preact-mount.js` (new)
- `src/client/core/dom.js`: export the existing icon catalog constant. No other change.
- `src/client/core/widget.js`: call `unmountAll(this)` during disposal, beside the existing cleanup.
- `src/client/core/dialog.js`: call `unmountWithin(owner, dialogRoot)` when a dialog closes, beside the existing cleanup.
- `tests/ui/ir-preact-mount.test.js` (new)
- `tests/ui/ir-bundle-guards.test.js` (new)
- `tests/ui/e2e/host-isolation.spec.js` (new)
- `tests/ui/e2e/host-fixture.js` (new)
- `samples/Workbench/wwwroot/isolation.html` (new)
- `tests/ui/e2e/README.md`: one row for the new spec.

## Build

1. Add `preact` (latest 10.x) to `dependencies`.
2. Add to `devDependencies`, for the fixture only: `react`, `react-dom`, `zone.js`, and `preact-host` as an npm alias of `preact` pinned to a different 10.x minor version than the runtime.
3. Write `core/preact-mount.js` exactly as [the specification, section 5, Mounting](../VISUALIZATIONS.md#mounting) describes: `mount`, `unmountWithin`, `unmountAll`, `Icon`. Use `h`, `render` and `useErrorBoundary`. Keep the roots in a `WeakMap` keyed by `w`.
4. `tests/ui/ir-preact-mount.test.js`, on happy-dom like the other unit tests: mount renders inside a shadow root; mount into a light-DOM container throws; a component that throws is caught and reported through a stub `w.showError`; `unmountWithin` and `unmountAll` run effect cleanups.
5. `tests/ui/ir-bundle-guards.test.js`, using esbuild's JavaScript API with `write: false` and `metafile: true` and the same options as `scripts/build-client.mjs`:
   - `ir-chart.js` has no input under `node_modules/preact`.
   - No input under `node_modules/preact/debug` or `node_modules/preact/devtools` in any entry.
   - The gzip size of the built `ir.js` is at most a budget constant: the size measured in this package before Preact is used, plus 7,168 bytes. Write the measured size and date in a comment beside the constant.
   - Every file under `src/client` that imports `preact` contains neither `dangerouslySetInnerHTML` nor `innerHTML`, except `core/preact-mount.js`.
6. `isolation.html`: a bare page with one `<interactive-report>` for the same report `index.html` uses, three empty host containers, and no scripts.
7. `host-fixture.js`: a small host program that mounts a React counter and a `preact-host` counter into the host containers and loads `zone.js`. The spec bundles it with esbuild at test time and injects it with `page.addScriptTag`.
8. `host-isolation.spec.js`, against Workbench:
   - Load order A: host fixture, then `ir.js`. Load order B: `ir.js`, then host fixture.
   - Before `ir.js` loads, record `Object.getOwnPropertyNames(window)`, wrap `window.addEventListener` and `document.addEventListener` to record calls, record `document.head.innerHTML` and `document.adoptedStyleSheets.length`, and start a `MutationObserver` on `document` with `subtree: true`.
   - Use the report: run a search, open and close the Actions menu, open and close a dialog.
   - Assert: no new `window` properties; no listeners added beyond a baseline list you record now and keep in the spec; no mutations outside the report element and nodes the host fixture made; `head` and adopted sheets unchanged; both host counters still increment when clicked; the zone's task count stays below a bound you measure now and record in the spec.

WP-05 and WP-11 extend this spec to use the calendar and the builder. Write it so adding steps is a matter of adding lines.

## Do not add

- Any component, any use of Preact outside `core/preact-mount.js` and its test.
- JSX, a JSX transform, `htm`, `preact/compat`, `@preact/signals`.
- Changes to `scripts/build-client.mjs`, code splitting, or new bundles.
- Exports from `preact-mount.js` beyond the four named.

## Done when

- `npm test` passes, including the two new unit test files.
- `npm run test:e2e` passes, including `host-isolation.spec.js` in both load orders.
- The report behaves exactly as before: no existing test was edited.
