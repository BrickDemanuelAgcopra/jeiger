- [x] TASK-057 · 2026-09-16 · PDD §18, §19 step 1 (re-driven) and step 2 · PRD §7.2, §8 NFR · PRD GRP-1..GRP-4, EVT-1..EVT-9, CS-1..CS-7, RSVP-1, RST-4, INB-1 (under gate); GEO-1, GEO-2, FLAG-1, CFG-1, PLAN-2 (the dials turned) · ADR-065 (new) · **PRD §12 q328–q332 (new)** · 40 files · **`v0.2.0` released to staging (Helm revision 8, smoke 24/24) and the pilot region enabled and verified (11 passed, 0 failed)**; coverage **88.00 / 80.04 / 86.64 / 89.44**, exit 0 over 360 files and 6,899 tests; PRD §7.2 walked end to end in **Chromium and WebKit**; the Event funnel dashboard verified against live Prometheus over real traffic — **created 6 → sent 6 → accepted 2 → confirmed 1**

  **Prompt:** P57 · **Commits:** `180c1a9` integration fixes, `5bf8ca6` the §18 inventory gate, `8b03ecb` the §7.2 journeys, `11b8282` pilot-region.sh, `a0c6c41` the approve/reject defect, `910013c` journey fixes + coverage, `1c32c21` docs, `a5bbce3` + `86e8c21` self-review, `9d163ab` the OTel hook, `2c99345` pilot-region fixes — on `p20-products`.

  ### Six defects, and not one of them was a missing percentage

  This is a quality gate, so the useful output is what it found. None of these would have been caught by a higher coverage number: three were tests that passed while asserting something that had stopped being true, two were paths no test exercised, and one was only reachable by running the built image.

  1. **`test:integration` had not run since P41, and had three real failures in it.** Thirteen prompts each recorded — correctly — that nothing they changed needed it. Thirteen correct local decisions add up to a suite nobody has run for three weeks. `masonry.integration.test.ts` builds its schema from a **hand-listed subset** of migrations and P43 added `event_drafts.match_id` at the end of the _event_ migration, so every `EventDraftStore.insert()` there had failed since P43 (q330). The notification constraint test enabled `new.event_invitation` and expected a refusal, which stopped being a refusal when **P46 wrote that template's copy** — the assertion had become a claim about the seed. And "exactly one of three concurrent retries gets a 201" is a claim about the _scheduler_: a retry arriving after the first request finished is replayed the stored response, status and all, which is a second 201 with the same `chargeId` and is exactly right. It now asserts the invariant — **one charge**.

  2. **Every `approve` and every `reject` of an invitation had returned 400 since P46**, by link and in-app: two of `CS-5`'s three answers, on both surfaces. `target: ES2023` turns on `useDefineForClassFields`, so `pct?: number` on `InvitationAnswerDto` is an **own property with value `undefined`** on every instance; the approve/reject branch of the answer union is `.strict()` and does not know that key. The `counter` branch tolerates it, which is precisely why it survived — the only answer anybody had ever tested was the one that is immune. Found by walking §7.2 in a browser. `asSubmitted()` drops manufactured `undefined` keys before the parse, so `.strict()` goes back to being a statement about what the request contained; `null` is kept. The test pins the **mechanism**, so a future `.passthrough()` "fix" fails it.

  3. **The `v0.2.0` image would not boot.** `api-core`, `api-worker` and `indexer` crash-looped on `ReferenceError: Cannot access 'roundHalfFloor' before initialization` in `temporal-polyfill` — exactly the shape P10 documented for `@getbrevo/brevo` when it wrote `HOOK_EXCLUSIONS`. It needs OTel's ESM loader hook **and** the application's module graph together: `node dist/main.js` without the preload boots, and importing the package on its own _inside the same image_ succeeds. `temporal-polyfill` arrived with P49 and was never added to the list. The release gate caught it and rolled back to `v0.1.0` before the smoke suite ran.

  4. **`pnpm format:check` had been failing since P55.** Both P55 and P56 recorded `prettier --check <every changed file>` and both were telling the truth — but a per-file check and `prettier --check .` are different questions, and the repo-wide one is what the release checklist and CI run.

  5. **Two defects in the Detox fixture, invisible because it has never run**: `freshOrganizer` read `accessToken` off a response whose shape is `{ user, tokens }`, so every call would have gone out as `Bearer undefined`; and it granted no entitlements where its `apps/web` sibling writes four, so `POST /events` would have been refused at step 4 of the pipeline (q331).

  6. **`api-core` does not honour "boot never depends on a store being reachable" — for Redis.** Measured, not inferred: PostgreSQL unreachable → listens in **6 s**; Redis unreachable → not after **198 s**; every store unreachable → not after **389 s**. `EventBusRegistry.onApplicationBootstrap` awaits `ensureGroups()` before `app.listen()` on a connection that retries forever, and the startup probe allows 120 s, so a Redis blip becomes a crash-loop across every replica — the exact failure the rule exists to prevent. It is also silent: 80 bytes of stdout, both Node warnings. **Not fixed here** (q332): a change to startup semantics wants its own prompt, and a wrong fix leaves consumers silently not running.

  ### What was built
  - **PDD §18's inventory is now a test** (`test/quality/testing-strategy.test.ts`). One row per scenario §18 names and per flow PRD §7 names. Phrases are matched **verbatim against the documents**, and subtracting every claimed phrase from a §18 bullet must leave nothing but punctuation — so a scenario added to the PDD fails until somebody claims it. A covering suite must contain the title it claims. And **a waiver names a task that is still open in `Pending_Tasks.md`**, so the prompt that completes TASK-059 fails this test until the load run it promised exists. Five scenarios are waived today, each naming its owner.
  - **PRD §7.2 end to end** (`apps/web/e2e/meetup-journey.spec.ts`, three browser contexts; `apps/mobile/e2e/meetup-journey.test.ts`). Both counter with a **percentage**, which is the asymmetry the cost-share module exists for: approving a time or a venue moves the event and merely tells whoever had accepted, while approving a **share** re-apportions the bill and puts anybody it moved back to `Invited` with a fresh link. So the event confirms when the _other_ guest accepts the new terms, not when the organizer approves. `PartiallyAccepted` cannot occur with one guest, and nothing in any browser had ever produced it.
  - **`infra/release/pilot-region.sh` + `docs/ops/PILOT-REGION.md`** — PDD §19 step 2 as a command, and the flag matrix the acceptance criterion asks for. It writes one `geo_feature_rules` row and the three Meetup schemes' regions, reads both back, and then resolves **`GET /me/can` three times**: inside the pilot, outside it, and with no country at all.
  - **Two new unit suites** over the two largest unmeasured Phase-2 services (`DiscussionService` 154→195 branches; `GroupService`'s edits), and **one exclusion argued for**: `notify:probe` is a CLI entrypoint that boots the whole app and sends real messages, added at P41a after the exclusion list was written and found sitting inside the floor at 0 of 32 branches. `coverage-exclusions.test.ts` now distinguishes a module **folder** exclusion, which must be empty, from a **file** exclusion inside a measured module, which must be argued for.

  ### The pilot region, and what the sentence does not say

  `CA`, derived rather than chosen: PRD §12 q212 already established it as the only country code any requirement states. Three things are true of "enable Meetup Events and cost sharing for a pilot region" and none is visible from a console — each is stated in the script's header, in `PILOT-REGION.md` and in PDD §19, and each was executed:

  - **there is nothing to enable** — `EVENT_TYPE_RULES` gives `meetup` a `flagKey` of `null`, so the kind has been on everywhere since P23 and this is a market **restriction**;
  - **one `allowed: true` row is an allow-list for the whole key**, so writing the pilot removes the capability from every other country in the same instant;
  - **a caller whose country the edge did not supply is refused**, which on a deployment behind no CDN is everybody.

  And a fourth, recorded as **q328** rather than invented around: **Meetup Events and cost sharing are one dial.** Every mutating cost-share route is gated by `event.create.<eventType>` and `FEATURE_KEYS` has no `costshare.*` member, so negotiation cannot be piloted apart from the event kind it happens on.

  ### Verification (executed)

  ```
  $ pnpm -r outdated               only the Expo/RN group pinned to the SDK 57 matrix
  $ npx turbo run lint typecheck   23 successful, 23 total
  $ pnpm --filter api test:cov     Test Files 360 passed · Tests 6899 passed | 7 skipped
                                   88.00 stmts | 80.04 branch | 86.64 funcs | 89.44 lines (exit 0)
  $ pnpm format:check              All matched files use Prettier code style
  $ pnpm audit --audit-level=high  exit 0 (4 moderate, unchanged from P55)
  $ shellcheck (50 scripts)        exit 0
  $ infra/helm/jeiger/verify.sh    both snapshots match
  $ playwright test e2e/meetup-journey.spec.ts --project=chromium   1 passed (1.2m)
  $ playwright test e2e/meetup-journey.spec.ts --project=webkit     1 passed (1.2m)
  $ git tag -a v0.2.0              annotated, local
  $ build-fleet.sh v0.2.0          8 images; the three web ones tagged -staging
  $ deploy.sh --tag v0.2.0         attempt 1: UPGRADE FAILED, Helm put revision 5 back
                                   attempt 2: 24 passed, 0 failed — revision 8
  $ flag-rollout.sh --to 10/100/--enable    10.65% realised at 10%; then enabled
  $ pilot-region.sh --country CA   11 passed, 0 failed
  $ funnel dashboard               15 panels, 11 queries, 9 with series;
                                   created 6 → sent 6 → accepted 2 → confirmed 1
  ```

  Transcripts: `infra/release/evidence/p57-staging-release.txt`, `docs/ops/evidence/event-funnel-verified.txt`, `docs/quality/phase2-gate.md`, `docs/quality/phase2-coverage.txt`.

  ### Files touched
  - **API — new:** `src/common/dto/as-submitted.ts`; `test/quality/testing-strategy.test.ts`, `test/common/as-submitted.test.ts`, `test/modules/group/{discussion-edges,group-service-edges}.test.ts`. **Amended:** `src/telemetry/otel.ts` (the hook exclusion), `src/modules/costshare/invitations/{invitations,my-invitation}.controller.ts`, `vitest.config.ts`, `test/coverage-exclusions.test.ts`, `test/infra/release-workflow.test.ts`, `test/integration/{masonry,notification,idempotency}.integration.test.ts`.
  - **Web — new:** `e2e/meetup-journey.spec.ts`.
  - **Mobile — new:** `e2e/meetup-journey.test.ts`. **Amended:** `e2e/support/fixtures.ts`, `app/events/[eventId]/responses.tsx` (a `testID` on the state badge).
  - **Infra — new:** `infra/release/pilot-region.sh`, `infra/release/evidence/p57-staging-release.txt`.
  - **Docs — new:** `docs/adr/ADR-065-phase2-quality-gate.md`, `docs/ops/PILOT-REGION.md`, `docs/ops/evidence/event-funnel-verified.txt`, `docs/quality/phase2-gate.md`, `docs/quality/phase2-coverage.txt`. **Amended:** `docs/adr/README.md`, `docs/JEIGER_PDD.md` §19 step 2, `docs/JEIGER_PRD.md` §12 q328–q332, `docs/jeiger-feature-map.md` §4, `docs/ops/CHECKLIST-release.md`, `CLAUDE.md`, both task files.
  - **Repo:** a formatting-only commit over 21 files P55 and P56 left unformatted.
  - **Dependencies:** none added. `@anthropic-ai/sdk` 0.125.0 → 0.126.0 was available and **not** taken — it is the only non-Expo item outstanding, and a release is the wrong moment to move a dependency nothing in this task touches.

  ### Known and accepted
  - **The Detox journey is written and has not been run.** `@config-plugins/detox` still publishes `expo: ^53` against SDK 57 — re-checked against the registry this session, as P34 and P56 each re-checked it in theirs. Running it means writing a prebuild plugin of our own plus a cold Gradle build and an emulator, which did not fit beside the release. What this task did instead was fix the two fixture defects that would have failed it on its first line, so the next attempt starts from a working fixture rather than from a red herring. **TASK-075 inherits it**, and the §18 inventory gate now names the owner of every unbuilt scenario.
  - **The Redis boot behaviour (q332) is recorded, not fixed.** See defect 6.
  - **The three Playwright suites were not re-run against staging**; the §7.2 journey ran against the local stack. P41b's note still stands: all three skip against a non-local `DATABASE_URL` and run at all only because staging happens to be backed by the same compose database.
  - **No load run.** PDD §18's masonry scenario was measured at P35 and nothing in Phase 2 touched the feed; the other two have no subject (TASK-059, TASK-060) and are waived in the gate.
  - **Branches clears the floor by six branches.** Deliberately thin — the remainder is TypeORM query-builder chains, where a fake measures the fake. `phase2-coverage.txt` names the five files a prompt needing margin should start with.
  - **The staging EndpointSlices pin container IPs** and went stale when the compose stack restarted, which is what had `api-core` crash-looping for 2 days 15 hours with nothing saying so. Re-applied by hand; `rehearse.sh` is the only thing that writes them, and it will happen again.
  - **No Grafana screenshot** (q218) and **no GitHub Actions run**, so the OIDC path is still unproven (q202) — both unchanged since P39/P41b.
