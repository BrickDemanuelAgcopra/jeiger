# ADR-049 — A rollout ends at `enabled` and not at 100%, a business route cannot be gated by a key no business plan can carry, and four other things only a deployed fleet could show

- **Status:** Accepted
- **Date:** 2026-09-13
- **Task:** P41 · TASK-041b
- **Refs:** PDD §19 step 1 (Rollout) · PRD §10 Phase 1 · PRD `FLAG-1`, `PLAN-2`,
  `BIZ-4`, `TAX-4`, `HOME-1` · CLAUDE.md (GitHub Actions, Testing) ·
  ADR-045 (the chart) · ADR-046 (the release pipeline) · ADR-048 (the staging
  seed) · PRD §12 questions 196, 215–218 ·
  `infra/release/flag-rollout.sh`, `infra/release/local/`,
  `docs/ops/CHECKLIST-release.md`, `docs/ops/RUNBOOK-incident.md`

## Context

P41a filled staging with data. This is the half that releases something into it:
cut `v0.1.0`, deploy all eight deployables, walk `masonry_home_v2` from 10% to
100%, run the Playwright suites, and write the two operational documents.

Two things had never happened before and both were overdue. **No release had
deployed more than one deployable** — P39's rehearsal ran `api-core` alone
because its subject was the rollback, and P40's cluster work needed nothing more.
And **the `e2e` job had been carried as "never executed" in every task record
since P28**, so twelve prompts' worth of browser specs had never met a running
API.

## Decision

### 1. A rollout has three steps, not two

PDD §19 step 1 reads "masonry behind `masonry_home_v2` at 10% → 100%". Taken
literally that is wrong, and the way it is wrong is invisible from inside.

`evaluateFlag` resolves a `rollout` flag as
`context.userId !== undefined && isInRollout(userId, key, pct)`. An **anonymous**
caller has no id to bucket, so it resolves `false` at every percentage including
a hundred — which `flags.controller.ts` documents, in the same file that explains
`/flags/evaluate` is `@Public()` _because the masonry feed is the landing page for
signed-out visitors_.

So a rollout driven to 100% and left there leaves `GET /feed/masonry` answering
`403 {reason:'flag'}` to every visitor who is not logged in, while every
signed-in check — the admin console, `/flags/evaluate`, a developer testing it —
reports the rollout complete. The evidence is in the transcript: at
`rollout 100` an anonymous read is refused; after `--enable` it returns twelve
cards.

`infra/release/flag-rollout.sh` therefore has three steps, and warns at `--to
100` rather than leaving the third to be remembered. Whether PDD §19 should say
so outright, or whether a rollout at 100 should simply resolve true for an
anonymous caller, is PRD §12 question 215 — the second is a product decision
about what the percentage _means_, not an implementation detail.

### 2. The rollout script verifies the rollout, because a 200 does not

`PUT /admin/flags/:key` answering 200 proves the write landed and nothing else.
Three things can be true at once: the write landed, the flag is off for
everybody, and nobody notices for a week — a flag left `disabled` at 10% is a
rollout that silently is not one, and the console's own response looks healthy.

So the script writes, reads back, and then answers both questions a rollout
actually raises:

- **What share is in**, computed from the **shipped** `isInRollout` over N
  synthetic ids rather than a reimplementation, against a tolerance of
  `200 / sqrt(n)` — exactly `FLAG-1`'s ±2% at the ten thousand users `FLAG-1`
  names, and wider only below it. An earlier `300 / sqrt(n)` gave ±3 at 10 000
  and would have accepted a distribution the requirement rejects.
- **Whether the live deployment agrees about one real user.** The same local
  computation predicts the answer for the smoke consumer, whose id comes back
  from its own login, and the script asks `/flags/evaluate` _and_
  `GET /feed/masonry` whether they agree. That is the half that makes it a
  statement about the deployment rather than about the algorithm.

### 3. "Against staging" means the API, and the web tier is served locally

`next build` inlines every `NEXT_PUBLIC_*` (PRD §12 q196, the reason the three
web images are built per environment). A browser pointed at a port-forwarded
`web-consumer` sends `Origin: http://127.0.0.1:PORT` while the bundle believes it
is `https://staging.jeiger.app`, so `assertSameOrigin` refuses every mutation —
which looks exactly like a broken CSRF implementation and is not.

So `e2e-against-staging.sh` points the suites at the **deployed API** through a
port-forward and lets each config's own `webServer` serve `.next/standalone`
locally — "exactly what `infra/docker/web.Dockerfile` assembles and runs", as
those configs already say. The tier under test is the API, its data, its
entitlements, its flags and its seeded accounts; the web tier is stateless and is
the same artefact either way.

Browsing the in-cluster pods instead would need a `global.scheme` knob invented
for a test and a second set of web images — two artefacts where the whole point
of a per-environment build is that there is one per environment.

The suites' own `databaseIsLocal()` rail is **not** defeated: it happens not to
bite only because this rehearsal's staging release is backed by the `infra/local`
compose PostgreSQL, so `127.0.0.1:5432` is both local and the database the
deployed API reads. On a real staging cluster they would skip, correctly.

### 4. A business route cannot be gated by a key no business plan can carry

`EntitlementMatrixService.activePlanIds` resolves a principal's plans by their
`userType`, and every plan carries exactly one `audience`. It follows that a
business account can only ever be granted keys whose `FEATURE_KEY_META.audience`
includes `business` — and therefore that `@Requires(k)` on a business-scoped
route is unreachable by construction unless `k` is a business-audience key.

`@Requires('venue.book')` gates `PUT /businesses/:businessId/venue` — a business
marking its **own** listing venue-capable (`BIZ-4`, feature map §7) — and
`venue.book` was `['consumer', 'organizer']`. `can()` denied with reason `plan`
whatever an administrator put in the matrix, and the dashboard said only "You do
not have access to this capability". Live since P33 wired the route.

`business` is added to that key, and a static sweep in `staging-seed.test.ts`
fails any business-scoped route gated by a key no business plan can carry —
because the alternative is discovering the next one in staging as well.

### 5. The chart does not hand a pod the path of a file it did not mount

`DATABASE_SSL_CA_PATH` and `NODE_EXTRA_CA_CERTS` both name a file inside
`paths.certDir`, which is a volume mounted only when the deployable carries
`storeCa: true` **and** the cluster-wide `storeCa.enabled` is on. Emitted anyway,
they produce

```
ENOENT … open '/run/jeiger/certs/postgres-ca.crt'
```

at boot, which reads like a broken image rather than a values combination. Both
`indexer` and `notification-worker` crash-looped on it the first time the fleet
came up, and P39's overlay had been working around it all along: `values-local.
yaml` restates api-core's entire thirty-key `configKeys` list for the sole
purpose of leaving those two out.

`jeiger.configMapData` now drops them when there is no CA to point at. Dropped
rather than `fail`ed, because `storeCa: false` is a legitimate documented state —
every `kind: web` deployable ships that way — and a render that refused it would
refuse the default values file.

## Consequences

- **`v0.1.0` is released to staging**, eight deployables, smoke 24/24. The
  release ran through `deploy.sh` with the arguments `deploy.yml` would pass.
- **286 Playwright specs pass against the deployed API** — 176 consumer, 42
  business, 68 admin — where the job had never run at all. Ten failures on the
  first run; every one was a real defect and is fixed.
- **Two of those ten were P41a's**, and both were the same shape: a fixture that
  changed the environment under a test asserting an ambient precondition. The
  eligibility row is removed (it revoked venue capability from every category
  rather than granting it to one — one `true` row makes a key an allow-list); the
  two test suites now establish their own preconditions. PRD §12 q217 records
  that the pattern will recur with every fixture a later prompt adds.
- **The two `.well-known` documents were build-time constants** and P41a's wiring
  could never have worked. Next prerenders a handler with no request input, so
  both baked in an empty `process.env` from the builder. `await connection()`
  fixes it; `export const dynamic` is refused by Next 16 under `cacheComponents`.
  Only fetching the document showed it — which is why `smoke.sh` checks the
  **shape** rather than the status.
- **There are no Grafana screenshots.** The image-renderer plugin is not
  installed and the alternative is a browser sign-in. What is committed instead
  is every panel of all seven dashboards with its expression run live against
  Prometheus — arguably better evidence, since a screenshot shows a chart and
  this shows whether the expression selects anything. PRD §12 q218.
- **`docs/ops/` exists**: a checklist that names what each failure means, and a
  runbook whose first line admits that no JEIGER incident has ever happened and
  that every procedure in it is derived rather than lived.
- **The `runbook_url` on all 26 alerts still points at `ALERTS.md`**, and was not
  repointed. `ALERTS.md` is the per-alert reference and already resolves (P40
  added a test asserting it); `RUNBOOK-incident.md` is the procedure layer above
  it and links down.

## References

- `infra/release/flag-rollout.sh` · `infra/release/local/{build-fleet,fleet-secrets,e2e-against-staging}.sh`
  · `infra/release/local/values-fleet.yaml`
- `docs/ops/CHECKLIST-release.md` · `docs/ops/RUNBOOK-incident.md`
- `infra/release/evidence/p41b-staging-release.txt` — the executed transcript.
- `docs/ops/evidence/dashboards-after-rollout.txt` — every panel, queried live.
