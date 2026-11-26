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
