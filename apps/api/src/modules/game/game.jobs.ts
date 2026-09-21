/**
 * The `game-forfeit` queue's job names and payloads (PDD §9.2).
 *
 * The queue is in `QUEUE_NAMES` with the comment this file implements: "RPS
 * cycle deadlines resolved with no client connected". `api-core` schedules;
 * `api-worker` drains.
 */

/** `QUEUE_NAMES`' entry, named once so the module and the processor agree. */
export const GAME_FORFEIT_QUEUE = 'game-forfeit' as const;

/** A cycle's deadline has arrived. */
export const CYCLE_CLOSE_JOB = 'cycle-close';

/**
 * What the delayed job carries.
 *
 * `closesAt` travels with it on purpose: thirty minutes pass between scheduling
 * and running, and in that time the cycle may have resolved early (both
 * revealed) or been replaced. The handler re-reads the row under the game's
 * lock and does nothing unless this is still the deadline it was scheduled for
 * — the rule `InviteExpiryProcessor` states and P47 generalised.
 */
export interface CycleCloseJob {
  readonly gameId: string;
  readonly cycleNo: number;
  /** ISO 8601. Compared against the row before anything is decided. */
  readonly closesAt: string;
}

/**
 * A countdown reminder is due (`RPS-4`; PDD §9.2, §21 `rps.reminders`).
 *
 * One job per **seat** per offset, so a commit can remove the committer's
 * reminders and leave the opponent's (`RpsReminders.cancelFor`).
 */
export const CYCLE_REMINDER_JOB = 'cycle-reminder';

export interface CycleReminderJob {
  readonly gameId: string;
  readonly cycleNo: number;
  /**
   * ISO 8601 — the deadline this reminder counts down to. The handler compares
   * it with the row under the game's lock, so a reminder for a window that has
   * since resolved or been replaced sends nothing.
   */
  readonly closesAt: string;
  readonly offsetMinutes: number;
  readonly seat: 'challenger' | 'challengee';
}

/**
 * The idempotency key of one reminder, and therefore its BullMQ job id.
 *
 * One function, because the scheduler writes it and the commit that cancels
 * must compute exactly the same string — a key that differed by one character
 * would leave every reminder standing, and only the delivery re-check would
 * notice.
 */
export function reminderKey(job: CycleReminderJob): string {
  return `rps-reminder:${job.gameId}:${String(job.cycleNo)}:${job.closesAt}:${job.seat}:${String(job.offsetMinutes)}`;
}

/** The periodic sweep that catches a game whose deadline is still far away. */
export const OUTAGE_SWEEP_JOB = 'rps-outage-sweep';

/*
 * `RPS-7`'s aggregation (P64). The queue is drained by `GameJobsModule` in
 * `api-worker` alone; the names live here so `api-core`'s admin route can
 * enqueue a rebuild without importing the worker module.
 */
export const GAME_STANDINGS_QUEUE = 'game-standings' as const;
/** `rps.stats_cron`: statistics, boards, badges and the cheat scan, in that order. */
export const STANDINGS_NIGHTLY_JOB = 'nightly';
/** The admin's on-demand rebuild of every board (`permission.games.manage`). */
export const STANDINGS_LEADERBOARDS_JOB = 'leaderboards';

/*
 * P84c · `RPS-8`, `AI-1`: the trash-talk bot. Its own queue, and the comment in
 * `QUEUE_NAMES` says why it is not `game-forfeit` — that queue decides matches
 * and this one waits on a vendor. Drained by `GameJobsModule` in `api-worker`.
 */
export const GAME_BANTER_QUEUE = 'game-banter' as const;

/** A cycle has resolved; write the line both seats are shown. */
export const CYCLE_BANTER_JOB = 'cycle-banter';

export interface CycleBanterJob {
  readonly gameId: string;
  readonly cycleNo: number;
}

/**
 * The idempotency key, and therefore the BullMQ job id.
 *
 * `(game, cycle)` and nothing more — unlike `reminderKey`, which carries the
 * instant it was scheduled for. A reminder can be *rescheduled* when a window
 * moves, and `QueueService.add` silently ignores an `add` whose id already
 * exists (P82a), so a stale id there is a reschedule that never happens. A
 * cycle resolves **once** and the line is about that resolution, so a second
 * `add` under the same id is exactly the duplicate this is meant to collapse.
 */
export function banterKey(job: CycleBanterJob): string {
  return `rps-banter:${job.gameId}:${String(job.cycleNo)}`;
}
