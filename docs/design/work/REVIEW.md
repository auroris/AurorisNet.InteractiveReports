# Review checklist

Each reviewer receives this file, the package's brief, [RULES.md](RULES.md), the applicable [visualization](../VISUALIZATIONS.md) or [parameter](../PARAMETERS.md) specification, and the diff. Run three reviewers per package, one per lens below, so each reads the diff with one question in mind. A fourth reviewer for packages that change SQL or parameter binding (WP-02, WP-03, WP-06, WP-08, WP-10, WP-12, WP-16) checks only the SQL lens.

Review the diff against the brief, not against what you would have built. Something the brief does not ask for is a finding even if it is good.

## Lens 1: scope and over-design

The implementer tends to build more than asked. Look for that first.

- **Ownership.** List every file the diff touches. Any file not under the brief's **Owns** is blocking, unless the implementer reported it and explained why.
- **Unrequested surface.** New element attributes, definition settings, options, events, public methods, exports, theme tokens, CSS custom properties, document fields, or error codes that the brief or specification does not name. Blocking.
- **Unrequested structure.** Base classes, registries, factories, plugin points, wrappers, generic form or field engines, configuration objects with one caller, helpers used once, "manager" or "service" modules, indirection for a future need. Important; blocking when it spans several files.
- **Unrequested generality.** Parameters nobody passes, options with one value, support for units, types or dialects the brief excludes, abstraction over two cases that could be two plain functions.
- **Unrequested dependencies.** Any change to `package.json` or `.csproj` package references beyond what the brief names. Blocking.
- **Churn.** Renames, reformatting, reordered members, rewritten comments, or "cleanups" outside the change. Important.
- **Defensive noise.** Null checks and try/catch for states the server or types already exclude; fallbacks that hide errors. Minor, or important when it hides a failure.
- **Compatibility code.** Readers for old document forms, migrations, fallbacks, deprecation paths, or notes about older versions. The project supports none of these. Blocking.
- **Leftovers.** TODOs, commented-out code, narrating comments, debug logging, unused imports.

For each finding, say what to delete or collapse. Prefer "remove X" to "refactor X".

## Lens 2: correctness and tests

- **Specification.** Each rule in the brief's spec sections is implemented as written: field names, values, defaults, error paths, limits, ordering. Note any rule that is missing or changed.
- **Metric ids.** For chart packages: per-view labels, formats and sorts attach to metric ids and survive adding or removing another metric.
- **Parity.** Every engine change in C# is mirrored in `src/browser-server`, with the same messages, and tested there.
- **State copy.** Every new document field is copied in `ReportStateResolver.Copy` and covered by a round-trip test.
- **Tests.** No existing test was edited, skipped or loosened, unless the brief says the behaviour changes. New tests would fail without the change: check at least one by reading what it asserts. Tests assert outcomes, not implementation details. Live-database tests exist for SQL changes, and the implementer said which databases ran them.
- **Dates.** Client date arithmetic works on year, month and day integers, never on milliseconds or local `Date` setters. Server-side date values are bound as typed parameters.
- **Commands.** The implementer reported `npm test`, `dotnet test`, and where required `npm run test:e2e`, with counts. A claim without counts is a finding.

## Lens 3: security, accessibility and host isolation

- **Injection.** No document value reaches SQL text, a class name, a style string, a CSS variable name, or `innerHTML`. Column names are resolved against the schema before use. Category values map to a palette index only.
- **Links.** Entry and cell links go through the existing edit-link and URL helpers.
- **Preact.** `render` is called only in `core/preact-mount.js`. Every Preact tree is mounted with `mount` into a shadow-root container and is unmounted on dialog close and widget disposal. No `preact/compat`, `preact/debug`, `preact/devtools`, JSX, `dangerouslySetInnerHTML`, or document- or window-level listeners. Text inputs use `onInput`.
- **Isolation gates.** For packages that add Preact UI, the host-isolation spec exercises the new UI, and its baselines were not loosened to make it pass.
- **Accessibility.** Controls have accessible names; the gallery uses `role="radio"` with `aria-checked` and roving tabindex; the calendar keyboard model matches the specification; live regions are polite; colour is never the only cue; text contrast holds on every palette colour.
- **Localization.** Every new string is in both `en.js` and `fr-CA.js`; month and weekday names come from `Intl`.
- **Migrations.** For M packages: behaviour, roles, accessible names and keyboard behaviour are unchanged; no end-to-end test was edited; unit-test edits follow markup only and still check the same behaviour; `ir.css` edits stay within the component's own rules; a changed `part` is documented in `docs/EMBEDDING.md`.

## SQL lens (packages that change SQL)

- Each dialect's SQL matches the specification's formulas or the existing emitter it extends, and avoids session-dependent functions (`DATEPART(weekday)`, `DATETRUNC`, Oracle `TRUNC(d, 'DAY')`).
- Oracle 11g paging and the SQLite and SQL Server variants are covered by golden tests.
- Range predicates keep `start` unwrapped on the left of the first comparison.
- Time-zone behaviour for `datetimeoffset`, `timestamptz` and `TIMESTAMP WITH TIME ZONE` matches the specification and is pinned by live tests.

## Output

Start with one line: **approve**, **approve after fixes**, or **reject**. Then list findings, most severe first, each with:

- severity: **blocking**, **important** or **minor**;
- location: `file:line`;
- the problem in one or two sentences;
- the concrete fix, preferring deletion.

Do not restate what the diff does, praise it, or suggest work outside the brief. If you are unsure whether something is a problem, say so and say what would settle it.
