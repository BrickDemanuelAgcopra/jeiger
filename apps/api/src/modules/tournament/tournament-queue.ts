/**
 * The `tournament` queue's names (TASK-244c, TASK-244d), in a file of their own
 * so `TournamentMatchService` (in `TournamentModule`, every process) can enqueue
 * without importing `TournamentJobsModule` (the worker's alone), which imports
 * `TournamentModule`.
 */

export const TOURNAMENT_QUEUE = 'tournament' as const;
export const TOURNAMENT_SWEEP_JOB = 'tournament-sweep';
export const TOURNAMENT_SWEEP_SCHEDULER_ID = 'tournament-sweep:v1';

/**
 * TASK-244d (`TRN-7`): a reported score confirms itself when nobody answered by
 * `tournament.score_confirm_hours`. A delayed job keyed on the match **and the
 * result row it is about** (`tournament-score-confirm:<match>:<result>`), so a
 * later report is a new job and a stale one finds a match that moved on.
 */
export const TOURNAMENT_SCORE_CONFIRM_JOB = 'tournament-score-confirm';

export interface TournamentScoreConfirmJob {
  readonly tournamentId: string;
  readonly matchId: string;
  readonly resultId: string;
}

export function scoreConfirmJobKey(matchId: string, resultId: string): string {
  return `tournament-score-confirm:${matchId}:${resultId}`;
}

/**
 * TASK-248d (`TRN-12`, q1453): a final match handed to the JEIGER rating. One
 * job per match — the match id is the idempotency key, so a redelivered
 * `tournament.match.final` envelope enqueues nothing, and the row's own key
 * (`tournament_rating_matches.match_id`) records it once whatever happens.
 */
export const TOURNAMENT_RATING_RECORD_JOB = 'tournament-rating-record';

export interface TournamentRatingRecordJob {
  readonly matchId: string;
}

export function ratingRecordJobKey(matchId: string): string {
  return `tournament-rating-record:${matchId}`;
}

/**
 * TASK-248d: a rating period that has ended is rated by a delayed job at its
 * end, keyed on the period; the job closes every period that has ended and the
 * sweep does too, so a lost job costs one sweep.
 */
export const TOURNAMENT_RATING_CLOSE_JOB = 'tournament-rating-close';

export function ratingCloseJobKey(period: number): string {
  return `tournament-rating-close:${String(period)}`;
}
