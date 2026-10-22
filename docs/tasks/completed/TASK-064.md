- [x] TASK-064 · 2026-09-17 · PRD RPS-7 (touching RPS-6, TS-1, TS-3, PROF-5, AUTH-6) · PDD §5.1, §9.5 (new), §21 (`rps.stats_cron`, `rps.leaderboard`, `rps.badge_thresholds`, `rps.cheat_rules`, `rps.cheat_report_reason`, `rps.stats_lookback_days`) · Feature map §13, §16, §31, §40 (Games) · files listed below · `turbo run typecheck` **13/13**, `turbo run lint` **10/10**, `turbo run test` **13/13** after the two catalogue-test updates (api 339 files / 6,369 · contracts 67 files / 1,397 · web 33 / 326 · ui 15 / 286 · game 5 / 42 · ui-native 12 suites / 322 · mobile 13 suites / 142 · admin 15 / 230 · business 8 / 189 · config 3 / 67); **integration** `rps-standings` 5/5, `rps` + `rps-challenge` 14/14 (k3s stopped for the run, the recorded OpenSearch limit); the PDD §18 gate 31/31; admin smoke `e2e/games.spec.ts` **4/4** (chromium + webkit); web smoke `e2e/games.spec.ts` **4/4** (chromium + webkit); `format:check` clean; `pnpm audit --audit-level=high` 4 moderate, 0 high, 0 critical

  **Prompt:** P64 · **ADR:** `docs/adr/ADR-072-rps-standings-and-integrity.md` · **PRD §12:** q359–q364 added (ranking and periods; the RPS badge vocabulary and thresholds; what a timing anomaly is and the report reason; region = country of the home location; Incognito as P71's contributor; erasure keeps the games).

  **What shipped**

  - **Read models recomputed, never incremented.** `rps_player_stats` (one row per player, `statsFromOutcomes` over `rps_games`), `rps_leaderboards` + `rps_leaderboard_entries` (a board per period × region, replaced whole in one transaction), `rps_cheat_reports` (the feed; `UNIQUE (game_id, user_id, kind)`). `RpsResultListener` recomputes both players on `rps.result`; `GameJobsModule` (`api-worker` only, importing `GameModule.forRoot({ processors: true })` so Nest resolves one instance — `test/composition-roots.test.ts` caught the gap) drains `game-standings` on `rps.stats_cron`: statistics → boards → badges → scan. An admin rebuild enqueues the `leaderboards` step and writes `admin_audit`.
  - **The arithmetic in `@jeiger/contracts`** (`rps-standings.ts`, 19 tests, `fast-check` added as a devDependency): `statsFromOutcomes`, `rankStandings` (wins → win rate → fewer forfeits given → who got there first → id, a total order), `isoWeekKey`/`leaderboardWindow` (ISO week, UTC), `rpsBadgesEarned`, `detectCheats` (mismatched reveal; fast commits in ≥ `minFastCycles` cycles), `historyEntryToViewState` (the arena's own `RpsHistoryRow` for both clients), and the wire schemas the routes and consoles parse.
  - **Who may be listed is profile's answer.** `privacy.hideFromLeaderboard` (fifth `ProfilePrivacySchema` key; the web and phone privacy forms gain the switch) and `LEADERBOARD_PROFILES` — `hiddenAmong` (the opt-out ∪ every `LeaderboardVisibilityRegistry` contributor; P71 registers Incognito) and `regionsOf` (the ISO country above `home_location_id` via geo). A throwing contributor, a failing port or an absent port hides everyone asked about; the viewer is told (`viewer.hidden`) and both clients render the sentence.
  - **Badges** — `rps_first_win`, `rps_hot_streak`, `rps_veteran` join `BADGES` (`awardedBy: 'earned'`; migration `1789003700000-RpsBadgeKeys` rewrites `user_badges_key_check` from the catalogue); the job sets them both ways through `EARNED_BADGES`, which refuses to override an administrator.
  - **Cheat findings are cases, never actions.** `RpsCheatScanService` reads `rps_game_log` through `entriesFor` alone (the append-only grep sweep walks the folder and stays green), records a finding once, and files an inserted row through the new `TRUST_DETECTIONS` seam in `modules/trust` (`reporter_id NULL`, routed like a report, evidence appended under the ceiling, none of a reporter's rules). A failed filing is a row with `case_id NULL`, shown as "not filed".
  - **Routes.** `GET /games/history` (keyset cursor), `GET /games/me/stats`, `GET /games/leaderboard?period&region` — declared before `:gameId`, with the route-order test; `GET /admin/games/{rooms,results,leaderboards,cheat-reports}` under `permission.games.read` and `POST /admin/games/leaderboards/rebuild` under `permission.games.manage` (new catalogue pair; Community Manager read + manage, Analytics and Trust & Safety read; the Read-only Auditor by derivation). `GameDataRightsContributor` erases the derived rows and keeps `rps_games` as `retained`.
  - **Web.** `/games` (record tiles, RPS badges off the own-profile view, history rows, "older games" as a cursor link) and `/games/leaderboard` (period and board as a GET form; hidden → a sentence; unbuilt → a sentence); `RpsStatsGrid` and `RpsLeaderboardTable` in `@jeiger/ui`; Games link on the profile hub; en/es copy.
  - **Mobile.** `app/games/index.tsx` and `app/games/leaderboard.tsx` over the same projection (`RpsStatsGrid`, `RpsLeaderboardRow` in `@jeiger/ui-native`); "Your games" on the profile hub; the opt-out switch in Settings › Privacy.
  - **Admin.** Games section built: RPS Rooms (live games + heartbeat), Rules (`SettingsScreen` over `rps.` — one editor), Results & Forfeits (`RESULT_SCREENS` presets, one query), Leaderboards (every board as built, `hiddenCount`, the audited rebuild for `permission.games.manage` and a sentence naming it for everyone else), Cheat Reports (the feed, linked to each case); the asset/skin manager is a panel naming TASK-102 (no invented nav child). Nav permission `permission.analytics.view` → `permission.games.read`; `BUILT_TASKS` gains TASK-064.

  **Files**

  - Contracts: `src/rps-standings.ts` (new), `src/badges.ts`, `src/profile.ts`, `src/config-keys.ts`, `src/rbac.ts`, `src/index.ts`, `package.json` (`fast-check 4.10.1` dev), `test/rps-standings.test.ts` (new).
  - API: `src/migrations/1789003600000-CreateRpsStandings.ts` + `1789003700000-RpsBadgeKeys.ts` (new); `src/modules/game/{entities/rps-standings.entity.ts, standings/rps-standings.store.ts, standings/rps-standings.service.ts, standings/rps-result.listener.ts, cheat/rps-cheat-scan.service.ts, contributors/game-data-rights.ts, admin/admin-games.controller.ts, dto/standings.dto.ts, game-jobs.module.ts}` (new), `games.controller.ts`, `game.module.ts`, `game.jobs.ts`, `README.md`; `src/modules/profile/privacy/{leaderboard-profiles.port.ts, leaderboard-profiles.service.ts, leaderboard-visibility.registry.ts}` (new), `profile.module.ts`, `dto/profile.dto.ts`; `src/modules/trust/detections/{trust-detections.port.ts, trust-detections.provider.ts}` (new), `trust.module.ts`; `src/infra/database/entity-registry.ts`, `src/infra/queue/queue.constants.ts`, `src/api-worker.module.ts`; tests `test/modules/game/{game-jobs, rps-standings.service, rps-cheat-scan, rps-result.listener}.test.ts` (new), `support/standings-fakes.ts` (new), `games.controller.test.ts`, `test/modules/trust/detections.test.ts` (new), `test/modules/profile/leaderboard-profiles.test.ts` (new), `profile.service.test.ts`, `test/admin-routes.e2e.test.ts`, `test/integration/rps-standings.integration.test.ts` (new).
  - UI: `packages/ui/src/game/rps-standings.tsx` (new), `src/index.ts`, `test/rps-standings.test.tsx` (new); `packages/ui-native/src/game/RpsStandings.tsx` (new), `src/index.ts`, `DESIGN.md`, `test/rps-standings.test.tsx` (new).
  - Web: `src/app/(consumer)/games/page.tsx`, `games/leaderboard/page.tsx` (new), `src/lib/server/games.ts`, `src/components/profile/privacy-form.tsx`, `src/app/(consumer)/profile/page.tsx`, `messages/{en,es}.json`, `e2e/games.spec.ts` (new).
  - Mobile: `app/games/{index,leaderboard}.tsx` (new), `app/(tabs)/profile.tsx`, `app/settings/privacy.tsx`, `src/lib/api/games.ts`, `test/games-screens.test.tsx` (new).
  - Admin: `src/app/(admin)/games/{page, rps-rooms, rules, results-forfeits, leaderboards, cheat-reports}/page.tsx` (new), `src/lib/server/games.ts`, `src/actions/games.actions.ts`, `src/components/games/rebuild-form.tsx` (new), `src/lib/nav.ts`, `test/unit/games.test.ts` (new), `test/unit/nav.test.ts`, `e2e/a11y.spec.ts`, `e2e/games.spec.ts` (new).
  - Docs: `docs/adr/ADR-072-rps-standings-and-integrity.md` (new), `docs/adr/README.md`, `docs/JEIGER_PRD.md` §12 q359–q364, `docs/JEIGER_PDD.md` §9.5 + §21, `docs/jeiger-feature-map.md` §13, §16, `CLAUDE.md`, `Pending_Tasks.md`.
  - Dependencies: `fast-check 4.10.1` (contracts, dev). `pnpm outdated`: only the Expo/RN SDK 57 group (pinned by design), React 19.3 (held by R3F's peer set) and `jsdom 30.1.0` (held since P59) — unchanged from P63; nothing new installed.

  **Verification**

  ```
  turbo run typecheck                     13/13
  turbo run lint                          10/10 (contracts: two unused imports and two map spreads fixed on the way)
  turbo run test                          13/13 — api 339 files / 6,369 tests (1 skipped, 6,370) · contracts 67 files / 1,397 ·
                                          web 33 files / 326 · ui 15 / 286 · game 5 / 42 · ui-native 12 suites / 322 ·
                                          mobile 13 suites / 142 · admin 15 / 230 · business 8 / 189 · config 3 / 67
  contracts test/rps-standings            19/19 — fast-check: stats are order-independent and self-consistent, a board is
                                          a permutation of the eligible rows in a total order, badges are monotone;
                                          ISO weeks at the year boundary; the two detectors; the history projection
  api test/modules/game/game-jobs         4/4 — the aggregation job: stats → boards → badges → scan in that order;
                                          idempotent on a second run; unknown job name throws; a failed filing keeps the row
  api test/modules/game/rps-standings.service
                                          14/14 — leaderboard exclusion: opt-out absent and told; absent port hides all;
                                          throwing contributor hides all; country boards; a region that lost its last
                                          listed player loses its board; minGames; weekly window; badges both ways
  api integration rps-standings           5/5 (67 s) — real rows: recompute + weekly window + keyset paging; a board
                                          replaced whole and a stale regional board dropped (found by this suite);
                                          forged reveal filed once, rescan files nothing; results presets; erasure keeps
                                          the games; migration down/up
  api integration rps + rps-challenge     14/14 (the P58/P61 suites, unchanged)
  api test/admin-routes, requires-sweep, composition-roots
                                          green — AdminGamesController swept; GameJobsModule resolves in api-worker
  api test/quality/testing-strategy       31/31
  api test/infra/helm-chart + contract    73/73 — api-worker scales on game-standings; surface digest regenerated
  admin e2e/games.spec.ts                 4/4 (chromium + webkit) — every screen reads its route (list or empty sentence), the rps.* headings on Rules, a Super Admin rebuilds (audit row shown), Trust & Safety reads the permission sentence
  web e2e/games.spec.ts                   4/4 (chromium + webkit) — a new account: empty record, no badge, unbuilt board, opt-out on /profile/privacy turns the board into the sentence; signed-out redirect
  mobile test/games-screens               6/6 — record tiles, RPS badges only, history rows, cursor paging, own row marked,
                                          opt-out as a sentence, unbuilt board as a sentence
  db:migrate / db:seed (local)            CreateRpsStandings1789003600000, RpsBadgeKeys1789003700000 applied; RBAC upserted
  pnpm format:check                       clean
  pnpm audit --audit-level=high           4 moderate, 0 high, 0 critical
  ```

  **Not done, and why**

  - **Detox was not run** (`apps/mobile`): no emulator or simulator here, as every mobile task has recorded. The two screens are covered by the Jest suite with the API mocked.
  - **`test:integration` as a whole was not run.** The three game suites ran with `jeiger-k3s` stopped for the duration (the OpenSearch container cannot start beside it — TASK-040's measurement); the first attempt without that left the engine returning 500s until the stale containers were removed. The heap cap in `test/setup/containers.ts` is still P05's file to change.
  - **The history row carries no stake** (q359): the event's cost is cost share's, and a read port for it is a later prompt.
  - **Incognito hides nobody until P71 registers** its contributor (q363); the registry, the failure policy and the viewer sentence are in place.
  - **Old-period boards are never deleted** (ADR-072 consequences); nothing reads them.
