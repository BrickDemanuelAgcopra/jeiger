/**
 * Scores entered offline, replayed later (`TRN-6`, `TRN-7`; TASK-248, PRD §12
 * q1402).
 *
 * A phone at a court with no signal keeps each score it could not send as a
 * **queued item**: a client id made once on the phone, the match, the
 * result it showed (`latestResult.id`, the match's result version on a wire
 * every app already parses — the row's numeric `version` is on no view) and the
 * two entries it showed, and the report. When it is back
 * online it replays the queue in one batch. The server answers every item on
 * its own:
 *
 * - **applied** — nothing was recorded on the match since; the score is
 *   reported exactly as if it had been sent then (the other side confirms it).
 *   A match that moved only for a court or a time still takes it;
 * - **matched** — the match already holds that very result (the other side, or
 *   staff, sent it): nothing changes;
 * - **conflict** — a different result was recorded since (`stale_version`), the
 *   match is final on another result (`already_final`), or its entries are not
 *   the ones the phone showed (`match_changed`). The item is **kept for the
 *   organizer** to apply (as a ruling or a correction, the paths those acts
 *   already take) or dismiss; nothing is overwritten;
 * - **refused** — the score is not legal, or the player may not report it: an
 *   answer, never stored, so a fixed copy may be sent again.
 *
 * The client id makes a replay **idempotent**: an item already received answers
 * what it answered the first time and records nothing twice.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import {
  MatchReportSchema,
  type GameScore,
  type MatchOutcome,
  type MatchReport,
  type MatchSide,
} from './tournament-rulesets.js';
import type { TournamentMatchStatus } from './tournament-states.js';
import { TournamentMatchDetailViewSchema } from './tournament-scoring.js';

/** The most queued items one replay sends. */
export const TOURNAMENT_OFFLINE_BATCH_MAX = 50;

/** What a stored queued item became (`tournament_offline_scores.status`). */
export const TOURNAMENT_OFFLINE_SCORE_STATUSES = [
  'applied',
  'matched',
  'conflict',
  'resolved',
  'dismissed',
] as const;
export const TournamentOfflineScoreStatusSchema = z.enum(TOURNAMENT_OFFLINE_SCORE_STATUSES);
export type TournamentOfflineScoreStatus = z.infer<typeof TournamentOfflineScoreStatusSchema>;

/** Why a queued item could not be applied (`tournament_offline_scores.conflict`). */
export const TOURNAMENT_OFFLINE_CONFLICTS = [
  'stale_version',
  'already_final',
  'match_changed',
] as const;
export const TournamentOfflineConflictSchema = z.enum(TOURNAMENT_OFFLINE_CONFLICTS);
export type TournamentOfflineConflict = z.infer<typeof TournamentOfflineConflictSchema>;

export const TournamentOfflineScoreItemSchema = z
  .object({
    /** Made once on the phone when the score was entered (a UUID); the replay's idempotency key. */
    clientId: IdSchema,
    matchId: IdSchema,
    /**
     * The match's latest result the phone showed (`latestResult.id`), or `null`
     * when it showed none: the version of the match's result it was entered on.
     */
    seenResultId: IdSchema.nullable(),
    entryA: IdSchema,
    entryB: IdSchema,
    report: MatchReportSchema,
    /** When it was entered on the phone; shown to the organizer, never trusted for ordering. */
    recordedAt: IsoDateTimeSchema,
  })
  .strict();
export type TournamentOfflineScoreItem = z.infer<typeof TournamentOfflineScoreItemSchema>;

/** `POST /tournaments/:id/offline-scores`. */
export const TournamentOfflineScoreBatchSchema = z
  .object({
    items: z.array(TournamentOfflineScoreItemSchema).min(1).max(TOURNAMENT_OFFLINE_BATCH_MAX),
  })
  .strict();
export type TournamentOfflineScoreBatch = z.infer<typeof TournamentOfflineScoreBatchSchema>;

/** A match as the replay compares it. */
export interface OfflineMatchState {
  readonly status: TournamentMatchStatus;
  readonly entryA: string | null;
  readonly entryB: string | null;
  readonly winnerSide: MatchSide | null;
  readonly outcome: MatchOutcome | null;
  readonly games: readonly GameScore[];
}

export type OfflineScoreVerdict =
  | { readonly kind: 'apply' }
  | { readonly kind: 'matched' }
  | { readonly kind: 'conflict'; readonly reason: TournamentOfflineConflict };

/** Whether the report says exactly what the match holds (side, outcome, every row). */
function sameResult(match: OfflineMatchState, report: MatchReport): boolean {
  if (match.outcome !== report.outcome) return false;
  if (report.winner !== null && match.winnerSide !== report.winner) return false;
  return (
    match.games.length === report.games.length &&
    match.games.every((game, index) => {
      const other = report.games[index];
      return other !== undefined && other.a === game.a && other.b === game.b;
    })
  );
}

/** What a queued item does to the match as it stands now (see the file's comment). */
export function offlineScoreVerdict(
  item: Pick<TournamentOfflineScoreItem, 'entryA' | 'entryB' | 'report'>,
  match: OfflineMatchState,
): OfflineScoreVerdict {
  if (match.status === 'void' || match.entryA !== item.entryA || match.entryB !== item.entryB) {
    return { kind: 'conflict', reason: 'match_changed' };
  }
  if (match.status === 'final') {
    return sameResult(match, item.report)
      ? { kind: 'matched' }
      : { kind: 'conflict', reason: 'already_final' };
  }
  if (match.status === 'awaiting_confirmation' || match.status === 'disputed') {
    return sameResult(match, item.report)
      ? { kind: 'matched' }
      : { kind: 'conflict', reason: 'stale_version' };
  }
  return { kind: 'apply' };
}

/** One item's answer in a replay. */
export const TournamentOfflineScoreResultSchema = z
  .object({
    clientId: IdSchema,
    status: z.enum(['applied', 'matched', 'conflict', 'refused']),
    conflict: TournamentOfflineConflictSchema.nullable(),
    /** A refusal's code (`invalid_score`, `not_found`, `transition` …); `null` otherwise. */
    error: z.string().nullable(),
    /** The match as it now stands; `null` when refused before it could be read. */
    match: TournamentMatchDetailViewSchema.nullable(),
  })
  .strict();
export type TournamentOfflineScoreResult = z.infer<typeof TournamentOfflineScoreResultSchema>;

export const TournamentOfflineReplayViewSchema = z
  .object({ results: z.array(TournamentOfflineScoreResultSchema) })
  .strict();
export type TournamentOfflineReplayView = z.infer<typeof TournamentOfflineReplayViewSchema>;

/** A stored queued item, as the organizer reconciles it. */
export const TournamentOfflineScoreViewSchema = z
  .object({
    id: IdSchema,
    clientId: IdSchema,
    matchId: IdSchema,
    status: TournamentOfflineScoreStatusSchema,
    conflict: TournamentOfflineConflictSchema.nullable(),
    seenResultId: IdSchema.nullable(),
    report: MatchReportSchema,
    recordedAt: IsoDateTimeSchema,
    submittedBy: z.string(),
    createdAt: IsoDateTimeSchema,
    resolvedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type TournamentOfflineScoreView = z.infer<typeof TournamentOfflineScoreViewSchema>;

/** `POST /tournaments/:id/offline-scores/:scoreId/resolve`. */
export const TOURNAMENT_OFFLINE_RESOLUTIONS = ['apply', 'dismiss'] as const;
export const TournamentOfflineResolutionSchema = z
  .object({
    action: z.enum(TOURNAMENT_OFFLINE_RESOLUTIONS),
    /** Required to apply: why the queued score replaces what the match holds. */
    reason: z.string().trim().min(1).max(500).nullable(),
  })
  .strict();
export type TournamentOfflineResolution = z.infer<typeof TournamentOfflineResolutionSchema>;
