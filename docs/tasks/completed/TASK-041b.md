- [x] TASK-041b · 2026-09-13 · PDD §19 step 1 · PRD §10 Phase 1 · FLAG-1, PLAN-2, BIZ-4, TAX-4, HOME-1 · ADR-049 · PRD §12 q215–218 (new) · 10 new files + 22 amended, listed below · **`v0.1.0` released to staging with all eight deployables** (smoke 24/24), the rollout driven 10% → 100% → `enabled`, and **the Playwright suites run for the first time since P28**: 286 passed across three surfaces, after ten real failures were fixed

  **Prompt:** P41 · TASK-041 — first staging release, flag rollout, ops checklist. The second half of the split; 041a is `d189daf` / `8483504`.

  ### What this closed

  Two things had never happened and both were overdue. **No release had ever deployed more than one deployable** — P39's rehearsal ran `api-core` alone because its subject was the rollback. And **the `e2e` job has been carried as "never executed" in every task record since P28**, so twelve prompts' worth of browser specs had never met a running API.

  ### The finding that matters most: a rollout ends at `enabled`, not at 100%

  PDD §19 step 1 says "masonry behind `masonry_home_v2` at 10% → 100%". Taken literally that is wrong, and the way it is wrong is invisible from inside.

  `evaluateFlag` resolves a `rollout` as `context.userId !== undefined && isInRollout(...)`. An **anonymous** caller has no id to bucket, so it resolves `false` at every percentage including a hundred — which `flags.controller.ts` documents, in the same file that explains `/flags/evaluate` is `@Public()` _because the masonry feed is the landing page for signed-out visitors_.

  So a rollout left at 100% leaves `GET /feed/masonry` answering `403 {reason:'flag'}` to every visitor who is not logged in, while the admin console, `/flags/evaluate` and any signed-in spot-check all report the rollout complete. Executed both ways: at `rollout 100` an anonymous read is refused; after `--enable` it returns twelve cards. `flag-rollout.sh` now has the third step and warns at `--to 100`. PRD §12 q215.

  ### Five defects before the release would even install

  Each found by running it, none visible on paper.

  1. **`fleet-secrets.sh` could not read `infra/local/.env`** — Compose's format is not shell, and `OPENSEARCH_JAVA_OPTS=-Xms512m -Xmx512m` makes `source` run a JVM flag as a command.
  2. **Dropping `OPENSEARCH_USERNAME` broke the migration hook.** The chart derives it from `opensearchRole`, so api-core authenticated as `jeiger_api` — a user the compose OpenSearch does not have — and `db:migrate:search` failed the pre-upgrade hook with `Response Error`, which is what OpenSearch says for a 401 and which names nothing. The override is keyed on `opensearchRole` read from the CHART, because `api-worker` is `role: worker` and `opensearchRole: api`.
  3. **The three web images were built at the wrong tag.** `jeiger.image` appends `-<env>` for a `kind: web` deployable (PRD §12 q196); with `imagePullPolicy: Never` the symptom is `ErrImageNeverPull` on three pods and a tag nobody wrote down — the exact failure `image-refs.sh` says it prevents, which happened anyway because the script was not asking it.
  4. **The chart hands a pod the path of a file it deliberately did not mount.** `indexer` and `notification-worker` crash-looped on `ENOENT … '/run/jeiger/certs/postgres-ca.crt'`: `DATABASE_SSL_CA_PATH` and `NODE_EXTRA_CA_CERTS` are emitted regardless of whether the store-CA volume exists. P39's overlay had been working around it all along — `values-local.yaml` restates api-core's entire thirty-key `configKeys` list for the sole purpose of leaving those two out. Fixed in `jeiger.configMapData`, once, instead of in four more key lists.
  5. **The two `.well-known` documents were build-time constants**, so P41a's wiring could never have worked. Next prerenders a handler with no request input into a static `.body` and bakes in the builder's empty `process.env`. Every layer read correctly — values file, ConfigMap, the pod's own `printenv` — and the document was still `{"applinks":{"details":[]}}`. `await connection()` fixes it; `export const dynamic` is refused by Next 16 under `cacheComponents: true`. **Only fetching the document showed it, which is why `smoke.sh` checks the SHAPE and not the status.**

  ### Ten Playwright failures, every one real

  First run: web 176/2 skipped, business 38 + **4 failed**, admin 62 + **6 failed**. Final: **176 / 42 / 68, zero failed.**

  - **`venue.book` gated a route no business account could ever pass.** `activePlanIds` resolves plans by `userType` and a plan carries one audience, so a business account can only be granted business-audience keys. `@Requires('venue.book')` gates `PUT /businesses/:businessId/venue` — a business marking its **own** listing — while the key was `['consumer','organizer']`. `can()` denied with reason `plan` whatever an administrator configured. Live since P33. A static sweep now fails any business-scoped route gated by a key no business plan can carry.
  - **P41a's single `category_feature_eligibility` row revoked venue capability from every other category.** `evaluateCategoryEligibility` returns ELIGIBLE when a key has _no_ rules, and its third documented semantic is that any `true` rule turns the key into an allow-list. The row granted nothing. The seed writes none now, and a test pins the semantics. (It also hid behind a Redis cache: deleting the row in `psql` changed nothing until the key was dropped.)
  - **Two specs read ambient state as their precondition** — the admin entitlements specs assumed an empty matrix; the claim-to-masonry spec busted the feed-order cache once before a poll five times shorter than `feed.order_cache_seconds`. Both were true of an empty environment and stopped being true when P41a seeded one. Both now establish their own precondition. PRD §12 q217.
  - Found on the way: **this task's own runner exported `DATABASE_URL` and not `REDIS_URL`**, and every cache buster in the fixtures `return`s silently without it. A hard failure now rather than a silent degradation.
  - Also, in the web server's output during a **passing** run: `MISSING_MESSAGE: messages.thread.someone (en)` — `message-thread.tsx` scoped to `messages.thread` and asked for `someone`, which lives at `messages.someone`. next-intl prints the key rather than throwing, so an unknown sender rendered as a person called "messages.thread.someone" and no test failed.

  ### Verification — all executed

  ```
  $ git tag -a v0.1.0            annotated, local (no remote; deploy.sh driven by hand)
  $ build-fleet.sh v0.1.0        8 images, tags derived by image-refs.sh
  $ fleet-secrets.sh             8 Secrets, 4 PostgreSQL roles and 4 Cassandra roles
  $ deploy.sh --tag v0.1.0       revision 5 · 24 passed, 0 failed
                                 (8 Deployments, each web surface's /api/health,
                                  and check_app_links at its PASS path)
  $ flag-rollout.sh --to 10      1046/10000 = 10.46% against 10% (±2.00)
  $ flag-rollout.sh --to 100     10000/10000, and the warning that this is not the end
  $ flag-rollout.sh --enable     anonymous GET /feed/masonry -> 12 items (was 403)
  $ e2e-against-staging.sh       web 176 passed / 2 skipped · business 42 · admin 68
  $ pnpm lint / typecheck        clean
  $ pnpm test                    api 264 files / 4957 passed, 1 skipped; 6 other packages
  $ pnpm format:check            All matched files use Prettier code style!
  $ shellcheck (49 scripts)      exit 0
  $ infra/helm/jeiger/verify.sh  both snapshots match
  ```

  Transcript: `infra/release/evidence/p41b-staging-release.txt`. Dashboards: `docs/ops/evidence/dashboards-after-rollout.txt` — every panel of all seven, its expression run live against Prometheus.

  **Files touched**

  - **New (10):** `infra/release/flag-rollout.sh`; `infra/release/local/{build-fleet.sh,fleet-secrets.sh,e2e-against-staging.sh,values-fleet.yaml}`; `docs/ops/{CHECKLIST-release.md,RUNBOOK-incident.md}`; `docs/ops/evidence/dashboards-after-rollout.txt`; `docs/adr/ADR-049-first-staging-release.md`; `infra/release/evidence/p41b-staging-release.txt`.
  - **Amended — chart:** `templates/_helpers.tpl` (the store-CA key drop), `values-staging.yaml` (`platform.mobile`), `snapshots/{staging,prod}.yaml`.
  - **Amended — apps:** `packages/contracts/src/feature-keys.ts` (`venue.book` audience); `apps/web/src/app/.well-known/*/route.ts` (`connection()`), `apps/web/src/components/messaging/message-thread.tsx`, `apps/web/test/unit/app-links.test.ts`; `apps/admin/e2e/{support/fixtures.ts,entitlements.spec.ts}`; `apps/business/e2e/{support/fixtures.ts,claim-to-masonry.spec.ts}`; `apps/api/src/modules/taxonomy/staging-seed.contributor.ts`; `apps/api/test/infra/{staging-seed,release-workflow}.test.ts`.
  - **Amended — docs:** `docs/RELEASE.md`, `docs/JEIGER_PDD.md` §19, `docs/JEIGER_PRD.md` §12, `docs/adr/README.md`, `infra/release/local/README.md`, `Pending_Tasks.md`.
  - **Dependencies:** `pnpm outdated` unchanged from 041a — the React Native / Expo group, which is P34's.

  **Known and accepted**

  - **No Grafana screenshots.** The image-renderer plugin is not installed, so `/render` is unavailable, and the only other route is a browser sign-in — which means typing a password into a form, which I do not do. What is committed instead is every panel of all seven dashboards with its expression run live against Prometheus: 4 of 44 select series, and each empty one is explained (no Stripe account here, no events until P43, no games until P58, and the store exporters are `infra/k8s/data`'s and not installed on this cluster). PRD §12 q218.
  - **The "Availability, trailing 30 days" panel reads 0.043 and it is meaningless here.** `increase(...[30d])` over a nine-hour-old cluster whose pods restarted repeatedly today extrapolates across counter resets. The check that settles it: `increase(…{status=~"5.."}[15m])` selects **no series**, and neither does the raw counter — there is no 5xx series in existence.
  - **The web tier under Playwright is served locally, not from the pod.** `next build` inlines `NEXT_PUBLIC_*`, so a browser on a port-forwarded pod has every mutation refused as cross-origin. The suites exercise the deployed API; the web tier is the same `.next/standalone` artefact either way. Recorded as deviation 8 in `infra/release/local/README.md`.
  - **The suites can run at all only because the staging release is backed by the compose PostgreSQL.** All three call `databaseIsLocal()` and skip against a non-local `DATABASE_URL`; `127.0.0.1:5432` happens to be both. On a real staging cluster they would skip, correctly — so "run the suite against staging" has a different answer there, and nobody has given it one.
  - **The Playwright specs write to the environment.** They register accounts, create categories and write config rows; `cleanUpAccounts` removes what it can and the rest are real rows. One of them also toggled a **flag** and restored the _shipped_ default rather than what it found — which on an environment where the rollout is complete silently un-rolls-out the home feed, with the release's own evidence still saying it is live. Found by checking the flag state after the last suite run; `setFlagState` now returns the previous state and the spec restores that, verified by re-running the suite and confirming `masonry_home_v2` is still `enabled` afterwards.
  - **The 26 `runbook_url`s still point at `ALERTS.md`** and were deliberately not repointed: that file is the per-alert reference and already resolves (P40 asserts it), and `RUNBOOK-incident.md` is the procedure layer above it.
  - **`RUNBOOK-incident.md` is v1 and says so in its third paragraph:** no JEIGER incident has ever happened, so every procedure in it is derived from the design and from the failures P36–P41 hit while building it, not from an outage.
  - **`colyseus` still answers nothing** — the P06 placeholder, exempted by name in `smoke.sh` until P59.
  - Carried over and still true: no GitHub Actions run has happened, so the OIDC positive path is unproven (q202); the CI `e2e` and `helm` jobs have still never run **in CI**, though the specs themselves now have; local Node is v22.20.0 against the pinned 24.20.0; the React Native / Expo upgrade group is P34's.
