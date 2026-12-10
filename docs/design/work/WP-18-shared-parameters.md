# WP-18 Shared parameters and download-only

**Wave 13. Depends on WP-17.**

## Goal

Several elements on a page share one parameter bar and one cutoff, and a report can be offered as a single CSV download button.

## Spec

[Parameters specification](../PARAMETERS.md), section 6.

## Owns

- `src/client/report/element.js`: the `parameter-source` and `download-only` attributes, and the `ir-parameters` event.
- `src/client/report/skeleton.js`: the download-only layout.
- `src/client/report/export.js`: the download-only button's export and truncation message.
- `src/client/locales/en.js`, `fr-CA.js`: entries in the `parameters` block.
- `src/client/ir.css`: the download-only button.
- `samples/Workbench/wwwroot/embedding.html`: a summary element with the bar, one follower, and one download-only follower.
- `tests/ui/ir-parameters.test.js`: follower behaviour, name filtering, the missing-source error, and the event's firing rule.
- `tests/ui/e2e/parameters.spec.js`: a follower and a download-only element share one `asOf`.
- `docs/EMBEDDING.md`: both attributes in the attribute table, and the event in the events table.

## Do not add

- A separate parameters element, a parameter group registry, or any lookup other than `document.getElementById`.
- Download-only formats other than CSV, or a download-only label attribute: `report-title` labels the button.
- Retries or polling for a missing source.

## Done when

`npm test` and `npm run test:e2e` pass, and the e2e test shows a download-only follower's request carries the source's `asOf`.
