- [x] TASK-041a · 2026-09-13 · PDD §19 step 1 · PRD §10 Phase 1 · AUTH-1, AUTH-3, AUTH-7, CFG-1, CFG-2, FLAG-1, GEO-1, TAX-1/2/4, PLAN-1, PLAN-2, BIZ-5, BIZ-6, MED-1 · ADR-048 · PRD §12 q204 (staging half resolved), q211–214 (new) · 23 new files + 24 amended, listed below · executed against a real single-node k3s: the seed ran as a Helm `post-install` hook, and **the deploy gate ran its POSITIVE path for the first time** — 12 passed, 0 failed, with a real session and a real internal role; 4955 api unit tests, 45 shell scripts shellcheck-clean, both chart snapshots match

  **Prompt:** P41 · TASK-041 — first staging release, flag rollout, ops checklist. **Split** into 041a (this) and 041b at the start of the session: 041a is the staging seed and the two verifications everything else needs; 041b cuts `v0.1.0`, deploys the full fleet, runs the Playwright suites against staging, rolls `masonry_home_v2` 10% → 100% and writes `docs/ops/CHECKLIST-release.md` and `docs/ops/RUNBOOK-incident.md`. 041b could not go first: every item in it needs seeded accounts.

  ### What this closed

  PDD §19 step 1 is one sentence and it could not be carried out, because there was no environment to carry it out in. `pnpm db:seed` seeds **reference data** and deliberately nothing else, and four separate decisions — each correct on its own, each recorded elsewhere — added up to a platform that could not be stood up:

  - **`entitlements` ships empty** (ADR-021, PRD §12 q33), so on a fresh database _every gated capability denies with reason `plan`_ — asserted on purpose by `plan-defaults.test.ts`.
  - **`user_roles` is never touched by a deploy** (`rbac-defaults.ts` says so), and `POST /admin/roles` is itself behind `@AdminOnly()`. **There is no sequence of HTTP requests that produces the first administrator.** The console is locked from the inside; the documented answer was `psql`. ADR-026 recorded the same shape for business Owners.
  - **No locations and no categories**, so `businesses.location_id` and `businesses.category_id` have nothing to point at and no business can be listed at all.
  - **No accounts**, so `smoke.sh` has run `SMOKE_ALLOW_ANONYMOUS=true` since P39 and has never proven that a session comes back — PRD §12 q204, "nobody owns creating them".

  And `seed.ts`'s own header had claimed since P07 that it runs "as a post-deploy step in staging". Nothing ran it.

  ### Four decisions worth the argument

  **The seed is a registry, not a script that knows every table.** Nine contributors — `geo`, `taxonomy`, `config`, `flags`, `identity`, `entitlement`, `business`, `content.media`, `rbac` — each registering into a `@Global()` `StagingSeedRegistry` in its own module's `onModuleInit`. The `DataRightsRegistry` shape, for the reason CLAUDE.md gives in as many words: one seeder inserting locations, categories, entitlements, users, media, products and grants would have to know nine modules' columns, and it rots in a specific way — a later prompt that adds a table has to remember to edit somebody else's file, and **nothing fails if it does not**.

  Two details are load-bearing. **`needs` is checked before a contributor runs**, because ordering alone lets one read a handle that is not there, insert a null subject and report success. And **the graph is `AppModule`** — the one real defect in the sibling data-rights registry is that it is "built from whatever the process instantiated: a module absent from `api-worker.module.ts` is a module whose rows survive an erasure, silently", and using the graph that already serves traffic makes that impossible rather than detectable.

  **Passwords are derived, not stored.** `STAGING_ACCOUNTS` is generated from `ROLES` (16 internal + 8 business + 6 organizer + 2 consumers), and each password is `HKDF(STAGING_SEED_SECRET, accountKey)`. Committed passwords put 34 working credentials in git; random-per-run reissues `SMOKE_USER_PASSWORD` on every release and breaks the next gate on a login that works. Derivation gives both properties: a rerun reproduces every credential and nothing committed can sign anybody in. An account that exists is **skipped, not updated** — a rerun must not reset a password somebody is using or resurrect one an erasure removed.

  **The entitlement matrix is unlimited, not guessed.** Every cell at its most permissive legal value, **derived from `FEATURE_KEY_META`** and filtered by audience. Picking `3` groups and `10` events a month would be inventing the commercial model in a seed script, where it would be copied into production by whoever needed a starting point. No price is written either, for the reason `plan-defaults.ts` gives; `organizer_starter` stays draft and its six subscribers are entitled anyway, because `activePlanIds` consults `status` only for an audience default.

  **`.well-known` is checked for shape, because an empty document is the failure.** Both routes have existed since P30 and **no environment has ever set the three values they read** — the chart declared none — so every deployment served `{"applinks":{"details":[]}}` and `[]`: the correct answer when no app is associated, and indistinguishable from a deployment that forgot. iOS and Android decline silently and every deep link opens the browser.

  ### Three defects found by running it, none visible on paper
  1. **`NODE_ENV` is the wrong signal for the production guard, and it would have failed every staging release.** `global.nodeEnv` is `production` in **both** environments — that is what puts Node itself in production mode. The guard keyed on it and would have refused the staging seed hook every time, with a failure reading as a broken seeder rather than a guard doing what it was told. Now keyed on the chart's own `global.env`, passed as `JEIGER_ENV`, plus a Helm `fail` that refuses to render the hook for a `prod` release at all — `helm template … --set seed.enabled=true` against prod is now a template error, executed and recorded.
  2. **`s0000001-…` is not a uuid** and **`media.uploaded_by` is NOT NULL.** Two `INSERT`s that could only fail against a real PostgreSQL. The id space is `5eed000N` (hex, reads as "seed"), and the listing's owner is now published as a ledger handle so the venue's photographs are not attributed to the restaurant's owner.
  3. **The new smoke check could not report what it found.** A `sed` backreference written as a literal `0x01`, so the PASS line printed no identifier — and passed. Found by the mutation test rather than by reading, against three stub origins (configured / served-but-empty / 404). P40's lesson in a new place.

  A fourth, in `notify:probe` itself: it read `row['status']` where the column is `outcome`, and reported FAIL for two messages that had been sent.

  ### Verification — all executed

  ```
  $ pnpm outdated             @simplewebauthn/server 14.0.2, @types/node 26.5.1 taken;
                              the rest is the React Native / Expo group (P34's)
  $ pnpm lint                 Tasks: 10 successful, 10 total · 0 errors
  $ pnpm typecheck            Tasks: 13 successful, 13 total
  $ pnpm test                 api 264 files / 4955 passed, 1 skipped · contracts 45 / 1039
                              web 16 / 202 · admin 13 / 210 · business 6 / 148 · ui 13 / 278
  $ pnpm format:check         All matched files use Prettier code style!
  $ shellcheck (45 scripts)   exit 0
  $ infra/helm/jeiger/verify.sh
                              lint OK · staging + prod snapshots match
  $ pnpm --filter api db:seed:staging
                              ran three times: 32 accounts / 24 grants / 2 listings /
                              12 products / 12 media on the second, and every insert
                              count 0 on the third
  $ helm upgrade … --wait     jeiger-seed Complete 1/1 in 60s, revision 2
  $ infra/release/smoke.sh --environment staging --tag v0.1.0-rc.5
                              12 passed, 0 failed — POSITIVE path, no SMOKE_ALLOW_ANONYMOUS
  $ pnpm --filter api notify:probe
                              2/2 delivered (Mailpit + the console SMS sink)
  ```

  The full transcript, including the three defects above and the mutation test, is `infra/release/evidence/p41a-staging-seed.txt`.

  **What the staging environment can now do that it could not this morning:** a seeded consumer and a seeded Super Admin both sign in and get a session; `GET /admin/flags` answers 200 for the Super Admin, 403 for a consumer, and 200-read/403-write for the Read-only Auditor; `GET /me/can` answers `event.create.meetup` **allowed** and `event.create.date` / `rps.challenge` / `gift.send` denied with reason **`flag`** rather than `plan` — which is PDD §19 step 1 realised; and `masonry_home_v2` flipped to 100% returns twelve hydrated cards from the seeded catalogue.

  **Files touched**

  - **New — `apps/api/src/infra/staging-seed/` (8):** `staging-seed.types.ts`, `staging-seed.registry.ts`, `staging-seed.module.ts`, `staging-seed.ledger.ts`, `staging-seed.guard.ts`, `staging-seed.ids.ts`, `staging-credentials.ts`, `scripts/seed-staging.ts`.
  - **New — contributors (9):** `modules/{geo,taxonomy,config,flags,identity,entitlement,business}/staging-seed.contributor.ts`, `modules/config/rbac/staging-seed.contributor.ts`, `modules/content/media/staging-seed.contributor.ts`.
  - **New elsewhere (8):** `packages/contracts/src/staging-accounts.ts`, `packages/contracts/test/staging-accounts.test.ts`, `apps/api/test/infra/staging-seed.test.ts`, `apps/web/test/unit/app-links.test.ts`, `apps/api/src/modules/notification/scripts/provider-probe.ts`, `infra/helm/jeiger/templates/seed-job.yaml`, `docs/adr/ADR-048-staging-seed-and-test-accounts.md`, `infra/release/evidence/p41a-staging-seed.txt`.
  - **Amended — `apps/api`:** `package.json` (`db:seed:staging`, `notify:probe`), `src/infra/infra.module.ts`, `src/notification-worker.module.ts` (caught by `composition-roots.test.ts`), the nine owning `*.module.ts`, `src/modules/geo/locations/location.store.ts` (`findByExternalRef`), `test/infra/helm-chart.test.ts` (+5 assertions).
  - **Amended — infra:** `infra/helm/jeiger/{values,values-staging,values-prod}.yaml`, `templates/_helpers.tpl` (`jeiger.seedEnv`, the app-link derivations, the prod `fail`), `snapshots/{staging,prod}.yaml`, `docs/SECRETS.md`, `infra/release/smoke.sh` (`check_app_links`).
  - **Amended — packages/docs:** `packages/config/src/env.schema.ts` (`consumerEnvSchema`), `packages/contracts/src/index.ts`, `docs/RELEASE.md` §4, `docs/JEIGER_PDD.md` §19, `docs/JEIGER_PRD.md` §12, `docs/adr/README.md`, `Pending_Tasks.md`.
  - **Dependencies:** `pnpm outdated` run; `@simplewebauthn/server` 14.0.1 → 14.0.2 and `@types/node` 26.5.0 → 26.5.1 taken as their own commit. Everything else outstanding is the React Native / Expo group, which needs an SDK alignment and a Detox re-run — P34's, as P38, P39 and P40 each recorded.

  **Known and accepted**

  - **The real-provider half of P41's prompt is not done.** `notify:probe` was executed and works, but against **Mailpit** and the **console SMS sink**: no SendGrid, Brevo or Twilio credential exists in this checkout. The probe is the command that answers it the day the keys exist, and it goes through `NotificationsService.trigger` rather than an adapter, so it exercises suppression, preferences, throttling, the template lookup, the render and the provider order.
  - **`security.mfa_required_for_internal_roles` is `false` in staging.** The blunt fix: with it on, the Super Admin's login answers an `MfaChallengeResponse` and the gate reports a working login as broken — exactly what PRD §12 q204 warned about. The better answer (derive a TOTP secret, let the gate compute the code) needs `oathtool` in `smoke.sh` and a Playwright fixture. PRD §12 q211.
  - **The six organizer accounts hold no role.** There is no `groups` or `networks` table until P42/P27, and `user_roles.scope_id` carries no foreign key — so a synthetic scope id _would_ insert and would be a grant on a group that does not exist. Reported as deferred, each naming the prompt that completes it.
  - **The media rows describe objects that were never uploaded.** Every database consumer works and the image 404s, which PRD §12 q197 already records as true of all public media in every environment.
  - **The pilot region and the category names are choices no document makes.** `CA` is the only country code any document states (q42); the seven category names are requirement-anchored but invented. Both are behind three refusals and reach no production. PRD §12 q212, q213.
  - **The seed hook is `post-install`, so `--wait` does not wait for it** and a **first** install's gate can reach `POST /auth/login` seconds early. From the second release onward the accounts are there. PRD §12 q214.
  - **The cluster is the P39/P40 k3s-in-Docker with the compose data plane**, so the deviations `infra/release/local/README.md` lists still apply; `values-local.yaml` deploys `api-core` alone, which is why the smoke suite checked one Deployment and `check_app_links` was mutation-tested against stubs rather than against a deployed `web-consumer` (041b deploys the web images).
  - **`pnpm test:integration` was not run.** Nothing in this diff touches a store client, a module graph's infra layer or an env schema's required set — the three things P38 ran it for. The seed's own contributors were exercised against the real PostgreSQL, Cassandra, Redis and OpenSearch by running it, three times, which is stronger than the suite would have been.
  - Carried over and still true: the CI `e2e` (Playwright) and `helm` jobs have never executed; no GitHub Actions run has happened, so the OIDC positive path is still unproven (q202); local Node is v22.20.0 against the pinned 24.20.0; the React Native / Expo upgrade group is deferred to P34.
