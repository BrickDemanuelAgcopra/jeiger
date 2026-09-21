# `game` module

**PRD areas:** `RPS-*` · **Implemented by:** P58 · TASK-058, P60 · TASK-060, P61 · TASK-061, P64 · TASK-064 · **Source of truth:** PDD §4, §9

RPS lifecycle, Colyseus integration, cycle timers, forfeits, result binding to cost-share, virtual goods

## Status

Built. P58 ships the domain (`game.service.ts`, the store, the append-only log), P60 the timers that talk
to people, P61 the challenge lifecycle, P64 the read models below, P84c the optional trash-talk bot.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `game.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.

## The trash-talk bot (P84c, `RPS-8`, `AI-1`; ADR-098)

`banter/rps-banter.service.ts` writes one generated line per resolved cycle into
`rps_cycles.banter`, and `GameService.roomView` decides whether to render it.

**It is platform copy shown to both seats**, and that is the whole of why it is allowed to exist.
PRD §12 q340 makes an emote an **id** so the room is not a free-text channel between two people who
may be strangers matched for a date — but q340 is about _relaying_ what a player composed. Nobody
composes this; JEIGER authors it, exactly as it authors `outcomeTextFor`'s "You lost the match on a
forfeit". So it broadcasts, carries no seat, hangs off the cycle rather than the emote relay, and no
client may send one.

**The model is shown a scoreboard**: the cycle number, the two hands, how it ended, which _seat_ won
and the score. No account, no name, no event title. A model never told a name cannot put one in a
line two people are about to read.

**It is P84b's job-and-a-column shape, and could not be anything else.** Nothing needing a
connection runs while the game row's lock is held (this module's own rule, measured at P60), so the
enqueue is an `afterCommit` effect and the model call happens in `api-worker` on the **`game-banter`
queue** — its own, because `game-forfeit` decides matches and a job waiting on a vendor must never
sit in front of a forfeit. The write is one conditional `UPDATE … WHERE banter IS NULL`, so a
redelivery, a retry and two workers reduce to exactly one; a line two players have read is never
replaced. `rps_trash_talk` is asked **twice** — by the writer and by the read — the ADR-097 §5 rule.

## The challenge lifecycle (P61)

`challenge/rps-challenge.listener.ts` turns an accepted RPS Challenge into a game. It handles
`event.participant.responded` and re-asks everything: the answer is `Accepted`, `RPS_BINDING.awaitsGame`
holds, the event is a Date Event in `PartiallyAccepted`, and one accepted invitee and the organizer are both
accounts. It then calls the idempotent `GameService.create`. It **rethrows** a failure so the event bus
redelivers it, because a lost game is an event that can never confirm. It is a subscription, not a call,
because cost share cannot import this module (ADR-069 §1, PRD §12 q349). PRD §7.1 steps 1–6 are
`test/integration/rps-challenge.integration.test.ts`.

## Standings, badges and the cheat feed (P64, `RPS-7`; ADR-072)

`standings/` holds the read models: `rps_player_stats`, `rps_leaderboards` + `rps_leaderboard_entries`
and `rps_cheat_reports`, all derived from `rps_games` and the log and **recomputed, never incremented**
(`RpsStandingsStore` is their only reader and writer; the arithmetic is `rps-standings.ts` in
`@jeiger/contracts`). `RpsResultListener` recomputes both players on `rps.result`; `game-jobs.module.ts`
— imported by `api-worker` alone, importing `GameModule.forRoot({ processors: true })` so Nest resolves
the same instance — runs `rps.stats_cron`: statistics → boards → badges (`EARNED_BADGES`, both ways) →
the scan. `cheat/rps-cheat-scan.service.ts` reads the log through `entriesFor` only and files a finding
once through trust's `TRUST_DETECTIONS` (a case with no reporter, never an action). What the boards may
say about a person — the opt-out, Incognito, a home country — is `LEADERBOARD_PROFILES` (profile),
injected `@Optional()`, and **absent means hide everyone**. `contributors/game-data-rights.ts` erases the
derived rows and keeps the games as `retained`. Routes: `GET /games/history|me/stats|leaderboard`
(declared before `:gameId`), `/admin/games/*` under `permission.games.read`, the rebuild under
`permission.games.manage`.
