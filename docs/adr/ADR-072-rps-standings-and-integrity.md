# ADR-072 — RPS standings and integrity: read models rebuilt from rows, a profile that answers who may be listed, and a scan that files rather than acts

**Status** Accepted · 2026-09-17 · P64 · TASK-064
**References** PRD RPS-7 · RPS-6 · TS-1 · TS-3 · PROF-5 · AUTH-6 · PDD §5.1 · PDD §9.2 · PDD §9.5 · PDD §21
(`rps.stats_cron`, `rps.leaderboard`, `rps.badge_thresholds`, `rps.cheat_rules`, `rps.cheat_report_reason`,
`rps.stats_lookback_days`) · Feature map §13 · §16 · §31 · §40 (Games) · ADR-025 (badges) · ADR-058
(the recognitions engine) · ADR-066 (the RPS domain) · ADR-032 (trust cases) · PRD §12 q359–q364

## Context

P58–P63 built a game that is decided under a row lock, logged append-only in Cassandra, and shown by two
clients. `RPS-7` asks for what comes after a match: history, statistics, badges and a leaderboard, with
feature map §13 giving the Super Admin "Gamification config, visualization", §16 filing "RPS badges" under
the recognitions rule engine, and §40 a Games section with five children. The prompt adds a cheat-report
feed to Trust & Safety and asks that the leaderboard respect an opt-out and Incognito.

No document names a ranking rule, a badge, a threshold, a region key, or what a "timing anomaly" is.
`modules/game` exports one service and may not read `profiles`, `user_badges` or `cases`; `modules/trust`'s
one intake takes a reporter and applies a reporter's rules; Incognito is P71's and does not exist yet.

## Decisions

### 1. The read models are tables the game module owns, and every row is recomputed

`rps_player_stats` is one row per player, written by `statsFromOutcomes` over the player's decided games —
never incremented. The `rps.result` listener recomputes the two players (so a redelivered envelope writes
the same row), and the nightly job (`GameJobsModule`, `api-worker` only, `rps.stats_cron`) recomputes
everyone, then builds the boards, sets the badges and runs the scan, in that order because each step reads
what the one before wrote. A board (`rps_leaderboards` + `rps_leaderboard_entries`, keyed by period,
period key and region) is replaced whole inside one transaction, so a reader never sees rank 1 of one
build beside rank 2 of another. A fallback game counts in `fallbacks` and nowhere else; a cancelled one
counts nowhere.

### 2. The arithmetic is in `@jeiger/contracts`, property-tested, and nowhere else

`rps-standings.ts`: `statsFromOutcomes`, `rankStandings` (wins, then win rate, then fewer forfeits given,
then who got there first, then id — a total order), `isoWeekKey` (ISO week, UTC), `rpsBadgesEarned`,
`detectCheats`, `historyEntryToViewState`. The service locks nothing and decides nothing about a figure;
the admin console and both clients draw what arrives. q359 and q361 record the rules as working defaults.

### 3. Who may be listed is profile's answer, through one port and one registry

`privacy.hideFromLeaderboard` is a fifth `ProfilePrivacySchema` key (the privacy service's "a contracts
change and nothing else"). `LEADERBOARD_PROFILES` answers `hiddenAmong` — the opt-out and every contributor of
`LeaderboardVisibilityRegistry`, where P71 registers Incognito (q363); only a decision hides, so an account
with no profile row yet is listed under the name fallback and told "not on this board yet" (the web smoke
found the sentence saying "you chose" to somebody who had chosen nothing) — and `regionsOf`, the ISO country above `home_location_id` through geo (q362). A contributor that
throws hides everyone it was asked about; the port absent from a process hides everyone; the port failing
hides everyone. The failure direction that shows less is the only acceptable one for a privacy decision,
and the cost — one board built short — is repaired by the next run. The viewer is told (`viewer.hidden`),
and both clients render the sentence rather than an empty section.

### 4. Badges go through `EARNED_BADGES`, both ways, and never over an administrator

Three keys join the catalogue (`rps_first_win`, `rps_hot_streak`, `rps_veteran`; q360), with a migration
that rewrites `user_badges_key_check` from `BADGE_KEYS`. The job calls `setEarned` with `true` and `false`,
so a raised `rps.badge_thresholds` revokes what it no longer earns; the port already refuses to override a
row an administrator granted or revoked by hand. Failures are logged and never fail the statistics.

### 5. A finding is a row and a case, never an action

The scan reads `rps_game_log` through `entriesFor` alone (the append-only sweep walks the folder) for games
that ended inside `rps.stats_lookback_days`, and reports two signals: a rejected reveal (ADR-066 §8 says
that is the entry a reviewer wants) and commits landing under `rps.cheat_rules.minCommitMs` after a window
opened in at least `minFastCycles` cycles. A finding is inserted into `rps_cheat_reports` first — `UNIQUE
(game_id, user_id, kind)`, so an overlapping window inserts nothing twice — and only an inserted row is
filed, so a case is never opened twice for one finding; a filing that fails leaves `case_id NULL`, shown
as "not filed". Trust gains `TRUST_DETECTIONS`: route by entity and reason through `CaseRoutingService`,
open or attach with `reporter_id NULL` (the column was made nullable for "a policy scan"), append the
detector's sentence as evidence under the case's ceiling, and apply none of a reporter's rules. `TS-2`'s
actions stay the moderator's.

### 6. The console is read-only but for one audited enqueue, on its own permission pair

`permission.games.read` (non-mutating: the Read-only Auditor and Analytics hold it by derivation, Trust &
Safety and the Community Manager explicitly) and `permission.games.manage` (the Community Manager: §16
files the RPS badges with the recognitions it owns). _Rules_ is `SettingsScreen` over `rps.` — one editor,
explained here, decided by `permission.config.edit`. The rebuild is an enqueue of the job's `leaderboards`
step, written to `admin_audit`. The asset and skin manager §40 names no node for is a panel naming
TASK-102, not an empty table.

### 7. Erasure keeps the games

`GameDataRightsContributor` deletes the person's statistics, board entries and cheat rows and reports the
`rps_games` rows as `retained`: a game is the other player's history too, and an id whose account is gone
resolves to nobody (q364). Export is the person's games from their seat, with their statistics.

## Consequences

- Two acceptance suites: `game-jobs.test.ts` runs the real processor over in-memory rows and asserts each
  step's output and their order; `rps-standings.service.test.ts` asserts the opt-out, the absent port,
  the throwing contributor, the regional boards and `minGames`.
- The nightly job is sequential per player on purpose (`oxlint-disable no-await-in-loop` with the P60
  reason) — a `Promise.all` over every player is the burst that waited 64 s each.
- A board older than its period stays in the table; nothing reads it and nothing deletes it. Housekeeping
  is a later decision. Within the current period, a build deletes every board it did not just write
  (`deleteBoardsNotIn`), because a region whose last listed player opted out would otherwise keep serving
  the previous build's board, stale and naming them — the integration suite found exactly that.
- `history` carries no stake: the event's cost is the cost share's, and the row's money column stays
  empty until a read port answers it (q359, still open).
- Detox and the admin and web smoke specs are written and unrun where the stack was absent; the session's
  evidence names which ran.
