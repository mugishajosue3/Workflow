



# CI Architecture
## Context and constraints
This project uses GitHub Actions on `ubuntu-latest` with Node 22 for lint, type-check, unit, integration, E2E, and build checks.
## Baseline measurements
Five successful baseline runs took 143, 149, 177, 188, and 194 seconds; median: 177s.
Median peak RAM was 3,275 MB; median disk growth was 2,754 MB (maximums: 3,372 MB and 2,755 MB).
Median stage times: install 15s, lint/type-check 15s, unit 6s, integration 44s, E2E 51s, build 11s.
All five baseline runs succeeded; test counts and individual retry counts were not recorded.
## Candidate architectures and comparison
A: Cached install and 4-worker unit tests; candidate timing, cache-hit, and resource results are not recorded.
B: Changed-file mapping selects test jobs; this is the selected design, but candidate measurements and false-negative probe results are pending.
C: Separate unit, integration, E2E, and build jobs transfer `node_modules`; artifact size and timing results are not recorded.
One reported Candidate C E2E run timed out waiting for Playwright's `webServer`; no five-run candidate comparison exists.
## Decision, trade-offs, and risks
Candidate B is selected by design choice, not as a measured performance winner; incorrect mappings could skip relevant tests.
Keep full-suite fallbacks for workflow/configuration and unmapped changes, and maintain mapper tests.
Acceptance remains unverified: target >=20% faster, <3-minute feedback, zero flakes over five runs, <7 GB RAM, and <14 GB disk.
## Running and maintenance
Locally run `npm run lint:ci`, `npm run test:unit`, `npm run test:integration`, `npm run test:e2e`, and `npm run build`.
Trigger Candidate B by push/PR or manual dispatch; inspect Actions job logs to investigate failures.
Update the selection map with its tests; roll back by restoring the full-suite workflow as the default.