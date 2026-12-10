# WP-19 Parameter seconds, Oracle session zone and documentation

**Wave 14. Depends on WP-18.**

## Goal

A report's SQL can read the cutoff and a period's bounds as whole seconds since 1970-01-01 UTC. SQL that runs on more than one database can then do arithmetic on them, as the RDAO portal does for stage hours and backlog age. No date difference function is common to SQL Server and SQLite. The documentation also states what `timeZone` does to a pooled Oracle session, and what a host must do with `asOf` when it resubmits a document.

## Spec

[Parameters specification](../PARAMETERS.md), section 2, as changed below.

| Type | Names bound | Value |
|---|---|---|
| `period` | `nameStartSeconds` | `nameStart` as whole seconds since 1970-01-01 UTC, an `Int64`, or `NULL` |
| | `nameEndSeconds` | `nameEnd` as whole seconds since 1970-01-01 UTC, an `Int64`, or `NULL` |
| (every report with `parameters`) | `asOfSeconds` | `asOf` as whole seconds since 1970-01-01 UTC, an `Int64` |

- Compute each value from the bound instant with `DateTimeOffset.ToUnixTimeSeconds()` in C#, and with `Math.floor(Date.parse(instant) / 1000)` in the browser server, which give the same number.
- They follow the existing rule: only names found in the base SQL are bound.
- `StartSeconds`, `EndSeconds` and `asOfSeconds` are reserved like the existing suffixes and `asOf`. A parameter name that, after expansion, equals another binding without regard to case is rejected with the existing message.

## Owns

- `src/InteractiveReport.Core/Execution/ReportParameters.cs`: the three bindings in `BindValue` and `ResolveValues`, and the two suffixes in `PeriodSuffixes`, plus `asOfSeconds` beside `asOf` in `ValidateDefinition`.
- `src/browser-server/parameters.js`: the same bindings and reserved names, with the same messages.
- `docs/design/PARAMETERS.md`:
  - Section 2's table gains the three rows above.
  - **What changes** item 2 says that `timeZone` is the existing definition field and also sets the database session's zone on Oracle and PostgreSQL. It also says that the value must be an IANA id or `UTC`; Windows ids are refused.
  - Section 1's startup list says the same about `timeZone`.
  - Section 2 states the SQLite form of a bound instant: Microsoft.Data.Sqlite's `DateTime` text, `yyyy-MM-dd HH:mm:ss[.fffffff]` with trailing zeros trimmed.
- `docs/API.md`, **Report parameters**: the three names, and one sentence for Oracle: "On Oracle, `timeZone` sets the session's zone with `ALTER SESSION`. Pooled connections keep it after the report returns them, so other code that shares the pool inherits it. Give such code its own pool, or set the same zone on every definition that shares the connection."
- `docs/EMBEDDING.md`, **Sharing parameters and a cutoff**: a resubmitted document keeps its `asOf`. A host that refreshes a report after its data changed, through `submitReportDocument` or `initialDocument`, deletes `asOf` from the document first. A follower refreshes only when its source does.
- Tests in `tests/InteractiveReport.Core.Tests/ReportParametersTests.cs` and `tests/browser-server`.

## Build

1. The three bindings, with a test on SQLite and SQL Server in the normal suite that selects each as a column and checks the number. Add the same on PostgreSQL and Oracle where the live-database tests run.
2. A test for each reserved name: a parameter `period` beside a parameter `periodStartSeconds`, and a parameter named `asOfSeconds`.
3. A test that a period without a value binds `NULL` for both seconds names, and that `periodEndSeconds` is capped by `asOf` exactly as `periodEnd` is.
4. The browser server matches each case, with the same numbers and messages.
5. The documentation changes listed under **Owns**.

## Do not add

- Seconds for `nameFrom`, `nameTo` or `date` parameters, milliseconds, or any other unit.
- Restoring the Oracle session zone when a connection is released. The connection is disposed by each caller in `ReportExecutor`, so restoring it needs code at every return path. This package documents the behaviour instead.
- Client changes under `src/client`.
- Changes to how instants bind on SQL Server.

## Done when

`dotnet test` and `npm test` pass, and a Workbench query on `ordersByPeriod` that selects `@periodStartSeconds`, `@periodEndSeconds` and `@asOfSeconds` returns the same numbers on both servers.

## Not in this package

These are possible later and unmeasured. Do not build them here.

- **A follower that listens on the document.** It would listen for the bubbling `ir-parameters` on the document, match the source by id, and clear the "source missing" banner when the source appears. That would remove the need for hosts to insert a source before its followers. WP-18 chose a single lookup on purpose.
- **Instants on SQL Server as `datetime2`.** IR binds them as `datetimeoffset`. Against a `datetime2` column, SQL Server converts the column, which may prevent an index seek. Measure on a large table before changing it.
