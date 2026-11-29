---
paths:
  - 'apps/api/test/**'
  - 'infra/**'
  - '.github/**'
  - '**/e2e/**'
---

# Phase gates, pilots, release rehearsal

Patterns learned while building these areas, moved verbatim from the root CLAUDE.md.
Loaded only when Claude works with files matching the paths above.

- **Gating a phase, and piloting a capability (`apps/api/test/quality`, `infra/release`, TASK-057).**
  A list a design document states and nothing checks is a list that rots: PDD §18's scenarios and
  PRD §7's flows are now a **test that reads the documents** — each row's phrase must appear verbatim
  in the section it cites, subtracting every claimed phrase from a bullet must leave nothing but
  punctuation, a covering suite must contain the title it claims, and **a waiver names a task that is
  still open in `docs/tasks/pending/`**, so completing that task fails the gate until the suite it
  promised exists. Run `test:integration` at a phase gate **even when no prompt needed it**: thirteen
  correct "nothing I changed needs it" decisions added up to three weeks of silent breakage. A suite
  that builds its schema from a **hand-listed subset of migrations** will drift the first time another
  module adds a column to a table it borrows. A test about a **constraint** constructs the state the
  constraint refuses rather than relying on which seeded rows happen to be in it. A **concurrency test
  asserts the invariant, not the scheduler** — `Promise.all` makes requests concurrent, not
  simultaneous, so "exactly one 201" is a claim about the machine while "every success is the same
  charge" is a claim about the code. **Restricting a capability to a pilot market is one
  `geo_feature_rules` row**, and three of its properties are invisible from a console: a kind with no
  flag was never off (so this is a restriction, not an enable), one `allowed: true` row makes the key
  an **allow-list** that removes it everywhere else, and a caller whose country the edge did not
  supply is **refused**. Verify a market rule by asking `can()` for a real person **inside, outside
  and with no country** — a 200 from the admin write proves none of it — and give the reversal the
  same three probes.
- **A gate walks the flow in the configuration it will ship in (Phase 3 gate, TASK-075).** Every earlier
  spec had turned a safety rule off to reach its subject, so five defects sat in the seams between them:
  walk the key flow **once with every default on** (the match rule, the region's verification) **and the
  edge's headers present** — added by a `context.route` on the web origin only, because `extraHTTPHeaders`
  also decorates the cross-origin game-server matchmake and trips its CORS. **Every hop forwards the edge
  headers**: a Server Action or a `can()` client that calls the API without `forwardedFromHeaders()` judges
  a region- or city-targeted capability from nowhere (`edge-forwarding.test.ts` sweeps it). **A rule that
  is a precondition of a mode is asked by every surface the mode governs**, not only by the feature keys the
  mode hook claims — the deck and likes carry no key (`viewerFactsOf(userId, now, place)`). **A state change
  a second process decides announces the same domain event the first path does**, after commit, or every
  listener misses that branch (`RPS_BINDING.announceConfirmed` → `event.confirmed` → the venue booking). **A
  page opened from a link is tested signed out.** A pilot is a command with `can()` probes as two real
  people (`pilot-date-events.sh`: verified in a pilot city allowed, unverified `mode`, elsewhere `flag`),
  and a staging release resets it (q457) — run it after each deploy. Coins stay behind
  `docs/legal/VIRTUAL-GOODS-SIGNOFF.md`, and both pilot scripts fail when `virtual_goods` is on.
  **A CHECK built from a live catalogue (`${list(X)}`) never widens on a long-lived database** —
  every test database is fresh, so only staging shows it: changing such a catalogue needs a migration
  that drops and re-adds the constraint (`RpsBadgeKeys`, `WidenDriftedCatalogueChecks`), and
  `test/quality/check-catalogues.test.ts` fails CI until the snapshot is updated beside one. **A new
  deployable, or the first real image of one, is a release event**: its Secret keys reach the rehearsal
  through `fleet-secrets.sh` and its health through `smoke.sh`, and both had to be taught `colyseus`.
- **A gate that runs the suites nobody runs, and a probe that never matched (Phase 5 gate, TASK-108).**
  Run **every** gate at the start, not only `lint typecheck test`: `infra/helm/jeiger/verify.sh` had been red
  since TASK-104b on a key one template named and no `envSources` entry supplied (`CALLS_JITSI_ORIGIN`), and
  only the full integration run found the next one. **A middleware `exclude()` on a URI-versioned app needs
  `version`** (`{ path: 'health/{*rest}', method: RequestMethod.ALL, version: '1' }`): without it Nest builds
  `/api/health/…`, which never matches `/api/v1/health/live`, so `BrandContextMiddleware`'s flag read ran on
  the **liveness** probe and a store outage would have restarted every pod (`geo.module.ts`,
  `brands.module.ts`). **Liveness touches no store** — `health.integration.test.ts` boots `AppModule` on a
  database with **no schema** on purpose, as the guard, and a suite that does need the schema calls
  `applyFullSchema()` (`test/integration/support/full-schema.ts`, every migration file, never a hand list).
  Each phase's flags are **one list script over a shared engine** (`phase-flags.sh`, whose
  `phase_flags_main <phase>` reads `WAVE_A`/`WAVE_B`/`HELD`/`EARLIER`/`HELD_WHY`), each list held to the catalogue by
  `test/infra/phase-flags.test.ts`'s `describe.each` — a new phase is a new list file and one test row, and a
  flag a later phase owns moves out of the earlier script's waves into its `EARLIER`. Advisories that appear
  between phases are cleared **at the gate** with `pnpm.overrides` scoped to the vulnerable range, and an
  unfixable one goes into `auditConfig.ignoreGhsas` only beside its row in
  `docs/security/dependency-exceptions.md` (reachability said). The migration audit since the previous tag
  checks every re-created CHECK only **widens** and every narrowed key keeps the unique index the previous
  release's `ON CONFLICT` names.
- **An image gate scans what ships, fails only on what has a fix, and trusts no action tag (`ci.yml` images,
  `infra/docker`, TASK-109a).** Scan every built image with `trivy image --scanners vuln --severity HIGH,CRITICAL
--ignore-unfixed --exit-code 1`: the fixable set is the one a commit can act on, and the rest is written down in
  `docs/security/prod-hardening.md` rather than waived inline. Install the scanner as **a release tarball held to its
  checksum**, the checksum taken after a `cosign verify-blob` against the vendor's release workflow — an action's
  tags can be re-published. Before blaming upstream, look at **where** a finding lives: every fixable one was base
  debris the process never runs (npm's bundled deps, corepack, yarn, an optional peer's native `tsc`) or a Debian
  update the pinned base predates, so the shipped stage runs `apt-get upgrade` and deletes the package managers,
  and `dockerfiles.test.ts` holds both. Scan locally from `docker save` tarballs in a container with a CA bundle
  (`node:*-slim` has none — the DB download fails on x509).
- **Dates and clocks in tests (TASK-165).** Two bombs went off on 2026-10-24/25: a test pinned `NOW` while the
  service read `Date.now()` for a 30-day window (#147), and a fixture wrote a London wall-clock time as a fixed `Z`
  instant, true only under BST (#145). The fixes: code under test takes `now = new Date()` and the test passes its
  `NOW` — never move the pinned date forward; a fixture builds an instant from the wall time **for the day** (the
  `londonAt` pattern in `apps/mobile/test/p94e-restaurant.test.tsx`); and a test comparing with a shell's `date`
  reads the same clock (`data-cassandra.test.ts`). `packages/config/testing/clock-shift.js` is a setup file in the
  api, web and mobile unit projects: `JEIGER_CLOCK_SHIFT_DAYS=60` or `JEIGER_CLOCK_AT=<instant>` (with `TZ=…` for
  DST) moves `Date` and keeps it ticking; unset, it does nothing. `clock-shift.yml` runs the unit suites weekly.
  **Not the integration suite**: only Node's clock moves, its stores keep theirs, and PostgreSQL `now()` against a
  shifted window failed 39 tests that are not product bombs (TASK-169a).
- **Slow fixtures go in a hook, and a random input a test depends on is fixed (TASK-199c).** A Playwright test's
  30 s budget is for what it asserts: `reindexBusinesses()` / `reindexProducts()` are synchronous child processes of
  ~15–18 s on CI, so they run in `beforeAll` (with its own `test.setTimeout`), never inline. Inline in `ai.spec.ts`
  they timed out whichever assertion came next (run 40461496668). Never raise the global timeout instead. A unit
  test that compares two random draws (two masonry seeds) is not a test of difference: it passes by chance. FNV-1a
  orders are correlated across seeds (132 of 20,000 random pairs gave the same 60-product order), so it uses two
  fixed seeds checked to differ.
- **Mutation checks as data, run on CI (TASK-241 follow-up, owner 2026-11-22).** A guard worth a mutation
  check gets an entry in `infra/quality/mutations/<task>.json`: the file, the guard's exact text, a broken
  version and the test that must then fail. `infra/quality/mutation-check.mjs --check <list>` proves every
  guard still occurs exactly once (no test runs, so it is safe on the owner's PC); the full run breaks each
  guard, runs its one test file, restores the file **from a copy, never from git**, and fails on a survivor —
  only through `.github/workflows/mutation.yml` (`gh workflow run mutation.yml`), because tests run on CI.
  A guard edited later breaks `--check` until its entry is updated.
- **A long serial spec holds a browser only for the person on stage (TASK-244j).** Every live WebKit page is a
  WPEWebProcess of 0.4–0.7 GB, and a jeiger-ci-b instance holds the whole stack in 10 GiB (`MemoryMax`, no swap):
  `tournaments.spec.ts` kept the organizer, Ana and Bea open for the whole story beside Cy, Fay, Gus and a
  stranger, and at the cap reclaim stalled everything — a frame took 57 s, a `fill` never landed, `waitForURL`
  timed out, Postgres dropped its connections and went into recovery — only on box B, only late in the shard.
  A person signs in once and between turns keeps **cookies, not a page**: `leave()` saves
  `context.storageState()` and closes the context, `enter()` opens a new one from it (one context per person at
  a time, so a rotated refresh token is never presented twice), and `afterAll` closes what a failed test left.
  Before blaming a spec or WebKit for minute-long stalls, read the runner the job's log names (`Runner name:`):
  `memory.events` of `/sys/fs/cgroup/ci.slice/ci-runner.slice/ci-runner-<n>.slice` (`max`, `oom_kill`),
  `journalctl -k | grep -i oom` on that box, and "the database system is in recovery mode" in `api-core.log`.
