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

/** The periodic sweep that catches a game whose deadline is still far away. */
export const OUTAGE_SWEEP_JOB = 'rps-outage-sweep';
