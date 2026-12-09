# WP-15 Screenshots and documentation pass

**Wave 10. Depends on WP-14 and M-08.**

## Goal

The documentation shows and describes the finished features consistently.

## Owns

- `scripts/docs-screenshots.mjs`, `scripts/build-screenshots.mjs`: new shots for the builder, a series chart, KPI tiles, and each calendar layout.
- `docs/images/` (new images only)
- `docs/USER-GUIDE.md`, `README.md` (the one-line feature list), `docs/EMBEDDING.md`

## Build

Read the user guide's Chart and Calendar sections end to end and make them consistent in terms and order with the rest of the guide. Add the screenshots. Fix only inconsistencies; do not restructure the guide.

## Do not add

- New guides, tutorials, or changes to code.

## Done when

`npm run test:docs` passes and `npm run build:help` succeeds.
