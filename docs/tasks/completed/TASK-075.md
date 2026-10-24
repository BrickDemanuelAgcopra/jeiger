- [x] TASK-075 · 2026-09-19 · PDD §17, §18, §19 step 3 · PRD §7.1 · PRD ANA-1 (dating slice), VER-1, DATE-1..DATE-7, RPS-1..RPS-8, FLAG-1, GEO-1 (under gate) · Feature map §13, §15, §30, §34, §37 · ADR-083 (new) · **PRD §12 q450–q461 (new); q438, q441, q442 answered or narrowed** · **`v0.3.0` released to staging (revision 12, smoke 25/25) after the gate refused the first attempt; PDD §19 step 3 on and verified (22 passed, 0 failed); PRD §7.1 walked end to end in Chromium and WebKit and on an Android phone; every Detox suite run for the first time; coverage 88.19 / 81.10 / 86.10 / 89.62 over 7,866 tests; the RPS load re-run; the Dating funnel dashboard verified against live Prometheus; the virtual-goods sign-off checklist recorded, unsigned, with coins off**

  **Prompt:** P75 · **Commits** (on `p75-phase3-gate`): `7aa5451` dating funnel, `3d91447` pilot script + staging daters, `ea0efb9` verification gates the deck, `28af362` RPS confirmation announced, `c14b686` web forwards edge headers, `04d9d34` Share Date for a signed-out contact, `5bc8930` the §7.1 web journey, `29265db` q438's fixture, `ea39e79` the room admits phones, `8c23ab3` + `5d2ec88` Detox, `e7de7b8` load, `e568606` format, `7d78911` + `11edb15` docs, `c4552da` coverage tests (a subagent's), `0db6bd4` release rehearsal fixes, `1420178` the CHECK migration + guard, and this record.

  ### Ten product defects, and why no earlier suite saw them

  Every earlier spec reached its subject by switching a neighbouring rule off — the match rule, the edge headers, the 3D arena — or had never run at all. This gate walked PRD §7.1 once **with every default on and the pilot applied**, ran the phone suites on a device, and then released:

  1. **An unverified dater kept swiping in a region that requires verification** — the P70 mode hook answers feature keys and the deck, a like, Discover, Liked You and Spotlight carry none. `viewerFactsOf(userId, now, place)` (q453).
  2. **Every web write and every web `can()` gate was judged from no country** — 13 Server Action files and `lib/server/can.ts` forwarded no edge headers, so no pilot-region Meetup (step 2) or pilot-city Date Event (step 3) could be created from the web. 107 calls fixed; `edge-forwarding.test.ts` sweeps them (q454).
  3. **An RPS-confirmed Date Event published no `event.confirmed`** — its venue was never asked for the booking (§7.1 step 6) and the Event funnel never counted it. `RPS_BINDING.announceConfirmed` after commit (q455).
     4–5. **A Share Date link could not be opened by its recipient**: `/share` was not public, and the page threw on every render (`dateStyle` + `timeZoneName`) (q456).
  4. **The room server refused every Android phone (403)** — React Native sends the socket's own `Origin`; P59 assumed a native client sends none. `upgradeOriginAllowed`.
  5. **A session refused a held seat corrupted the holder** — Colyseus drops it through `onDrop`, which marked the real holder disconnected and threw `not joined`. Mutation-checked.
  6. **The rehearsal could not run the real game server** — v0.3.0 is the first release with P59's `colyseus`; its Secret lacked `GAME_SERVICE_TOKEN`, it crash-looped, and **the gate rolled back to v0.2.0**. `fleet-secrets.sh` had no value for the key and its parser stopped a `secretKeys` list at a comment; `smoke.sh` still exempted `colyseus` as P06's placeholder and now asks `/health/ready` (q460).
  7. **Two CHECK constraints never widened on long-lived databases** — migrations interpolate live catalogues, so fresh test databases match while staging kept its first list: a selfie upload answered 500 (`media_owner_type_check` lacked `verification`, and `conversation` since P24). An audit of all 112 catalogue-built CHECKs found two; `WidenDriftedCatalogueChecks` rewrites them and `check-catalogues.test.ts` fails the next change without a migration (q461).
  8. **`pnpm format:check` had been failing since P74** (`apps/admin/next-env.d.ts`).

  And fixture/spec defects in suites that had never run: **q438 was the fixture** (`freshAccount`'s display name was six base-36 clock digits, so organizer and invitee collided within 1.3 s — `apps/admin` had fixed its copy at P32); the Detox fixture enabled flags without dropping their cache; `invitation` never gave its organizer Date Mode; `journey` signed in as an account no seed creates; Android's two picker dialogs, a send button below the fold, a Fabric-flattened badge, a same-route deep link that does not re-read, a long-press on the list; and the pilot script's `?keys=a,b`.

  ### What was built
  - **The dating funnel** (`DATING_FUNNEL_STEPS` + pure mappings in contracts, swept; `DatingFunnelRecorder` in analytics, called from `DatingEvents` and the verification service; `jeiger-dating-funnel` dashboard beside the Event funnel's date rows and RPS endings; PDD §17 row).
  - **PDD §19 step 3 as a command**, `infra/release/pilot-date-events.sh`: `date_events`/`rps_challenge` enabled for `{countries:[CA], cities:[Toronto, Ottawa, Hamilton]}`, `photo_verification` + `photo_verification_required` in CA, the four date schemes narrowed to CA, `virtual_goods` asserted off, and `can()` for two seeded daters (`STAGING_DATER_KEYS`, Date Mode from a new `ProfileStagingSeedContributor`; the badge granted through the audited admin route, never seeded). `pilot-region.sh` now asserts `virtual_goods` rather than the step-3 flags.
  - **PRD §7.1 end to end**: `apps/web/e2e/date-journey.spec.ts` (match → Suggest a Date → product Theme → venue → RPS → inbox → accept → best-of-three → Confirmed at loser 100% → venue booking → Share Date opened signed out; pilot headers via `context.route` on the web origin only); `apps/mobile/e2e/play.test.ts` plays a fresh challenge to Confirmed against `RoomOpponent` (API move + room nudge).
  - **`docs/legal/VIRTUAL-GOODS-SIGNOFF.md`**: the checklist PDD §19 step 3's sign-off is made against — gambling/lottery, loot-box (`drop_rate`), stored value, age (q6), stores, refunds, per jurisdiction — every answer blank.

  ### Verification (executed)

  ```
  $ pnpm -r outdated                 only the held pins
  $ npx turbo run lint typecheck     23 successful, 23 total
  $ npx turbo run test (non-api)     12 successful, 12 total
  $ pnpm --filter api test:cov       Test Files 434 passed · Tests 7866 passed | 7 skipped
                                     88.19 stmts | 81.10 branch | 86.10 funcs | 89.62 lines (exit 0)
                                     (first run: 79.04% branches — below the floor; 12 test files added)
  $ pnpm format:check                All matched files use Prettier code style
  $ pnpm audit --audit-level=high    exit 0 (3 moderate)
  $ shellcheck --severity=warning    51 scripts, exit 0
  $ infra/helm/jeiger/verify.sh      snapshot matches (3397 lines)
  $ apps/game vitest (unit/integr.)  66 passed / 21 passed
  $ playwright date-journey.spec.ts  chromium + webkit: 2 passed (1.3m)
  $ playwright (all web, chromium)   105 passed, 1 failed (events.spec — q438) -> events.spec 12/12 over 3 repeats
  $ detox (jeiger_detox, Android 36) play 4/4 · journey 4/4 · invitation 4/4 · meetup-journey 1/1 · dating 3/3
  $ pnpm --filter @jeiger/game load  1,000 rooms: 1,000/1,000 matches, 0 errors, reveal->room p95 619 ms
  $ k6 rps-cycle-burst + drain       500/0 failed, p95 573 ms; drained 17.5 s, 0 failed, 2,500/2,500 timers
  $ deploy.sh --tag v0.3.0           rev 9 refused (colyseus) -> rolled back, 24/24 on v0.2.0;
                                     rev 11 24/24; rev 12 (tag moved to the migration) 25/25
  $ pilot-date-events.sh             22 passed, 0 failed (verified Toronto allowed; unverified mode;
                                     Montreal/US/no headers flag; virtual_goods off)
  $ migration down/up (rolled back)  after down: narrowed · after up: widened; audit 0 drifted
  $ dating funnel vs Prometheus      15 queries valid, 5 with series; verification steps non-zero
  ```

  Transcripts: `infra/release/evidence/p75-staging-release.txt`, `docs/ops/evidence/dating-funnel-verified.txt`, `docs/quality/phase3-gate.md`, `docs/quality/phase3-coverage.txt`, `docs/quality/phase3-load.md`.

  ### Files touched
  - **Contracts:** `src/dating-funnel.ts` (new), `src/staging-accounts.ts`, `src/index.ts`; tests `dating-funnel.test.ts` (new), `staging-accounts.test.ts`.
  - **API:** `modules/analytics/dating-funnel.recorder.ts` (new), `analytics.module.ts`, `dating/dating.events.ts`, `dating/dating.types.ts`, the five `viewerFactsOf` callers, `profile/directory/dating-profiles.{port,service}.ts`, `profile/seed/profile-staging-seed.contributor.ts` (new), `profile/profile.module.ts`, `trust/verification/person-verification.service.ts`, `costshare/binding/rps-binding.{port,provider}.ts`, `game/game.service.ts`, `telemetry/metrics.constants.ts`, `migrations/1789005600000-WidenDriftedCatalogueChecks.ts` (new); tests: `analytics/dating-funnel.test.ts`, `profile/profile-staging-seed.test.ts`, `quality/check-catalogues.test.ts` + snapshot (new), 12 coverage test files (c4552da), and amendments to the game, verification, dating-profiles, observability, release-workflow, testing-strategy and three integration suites.
  - **Game:** `src/server.ts` (`upgradeOriginAllowed`), `src/rooms/rps-room.ts`; `test/upgrade-origin.test.ts` (new), `test/integration/rps-room.integration.test.ts`.
  - **Web:** 13 `actions/*.actions.ts`, `lib/server/can.ts`, `lib/routes.ts`, `lib/share-date-view.ts` (new), `app/(consumer)/share/date/page.tsx`; tests `edge-forwarding.test.ts` (new), `event-actions`, `routes`, `share-date`; e2e `date-journey.spec.ts` (new), `support/{api,fixtures}.ts`.
  - **Mobile / ui-native:** `e2e/{play,journey,invitation,meetup-journey}.test.ts`, `e2e/support/fixtures.ts`; `ui-native` `ProductCard.tsx`, `MasonryFeed.tsx` (test ids).
  - **Infra:** `release/pilot-date-events.sh` (new), `release/pilot-region.sh`, `release/smoke.sh`, `release/local/fleet-secrets.sh`, `observability/dashboards/jeiger-dating-funnel.json` (new), `release/evidence/p75-staging-release.txt` (new), `apps/game/load/results/2026-09-19-1000-rooms-p75.json` (new).
  - **Docs:** `adr/ADR-083-phase3-quality-gate.md` (new), `adr/README.md`, `JEIGER_PDD.md` §17 + §19 step 3, `JEIGER_PRD.md` §12 q450–q461 (+ q438/q441/q442), `jeiger-feature-map.md` §34, `ops/PILOT-REGION.md`, `ops/CHECKLIST-release.md`, `ops/evidence/dating-funnel-verified.txt`, `legal/VIRTUAL-GOODS-SIGNOFF.md`, `quality/phase3-{gate,load,coverage}`, `CLAUDE.md`, both task files.
  - **Dependencies:** none added; nothing outstanding but the held pins.

  ### Known and accepted
  - **Settlement** (§7.1 step 7) is TASK-077's. **iOS Detox** needs macOS. **The 3D arena cannot load on the Android emulator** (q441, narrowed: the `require` returns `undefined`); the phone journey runs in 2D.
  - **The web journey starts from the match**, because the product card cannot name a match with the match rule on (q450).
  - **Ten `lib/server` read modules** forward no edge headers; `apps/business`/`apps/admin` actions were not swept (q454).
  - **A phone relaunched mid-match is refused its own seat** for the reconnection window (q458); **the phone prints participant statuses as raw enums** (q459); **a verification refusal reads "turn Date Mode on"** (q453).
  - **Each staging release switches step 3 off** (q457): the pilot script is a post-release step, and it was re-run after revision 12.
  - **The dating dashboard's like/match panels read 0** on staging: one event per new series is invisible to `increase()`, and api-core restarted twice; only the verification steps were repeated (`dating-funnel-verified.txt`).
  - **One combined five-suite Detox run degraded the emulator** (time-outs, no assertion failures); each suite then passed alone after a restart. **A full `test:cov` at default workers was reaped for low memory**; `--maxWorkers=4` completed. **Docker Desktop's engine stopped answering once** and was restarted with the user's approval; the staging EndpointSlices were re-pointed twice.
  - **No GitHub Actions run** and the tag is local, as for v0.2.0.
