/**
 * The tournament module's refusals and how each reaches the wire (`TRN-*`,
 * TASK-244b). One error class with a closed reason, mapped to a status in one
 * place, so a service never throws an HTTP exception and a controller never
 * decides what a rule meant.
 */

import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';

export type TournamentRefusal =
  /** Not there, not yours, not published, or the switch is off for you: one 404. */
  | 'not_found'
  /** `can()` refused; `details.reason` is the pipeline's step. */
  | 'capability'
  /** The state machine does not allow this from where the row is. */
  | 'transition'
  /** Registration is not open for this division. */
  | 'registration_closed'
  | 'already_entered'
  | 'offer_expired'
  | 'invite_expired'
  /** TASK-244c: the rail asked for is not one `tournament.payment_rails` offers here. */
  | 'rail_unavailable'
  /** TASK-244c: card entry while the organizer has no payouts-enabled Connect account. */
  | 'payee_unpayable'
  /** TASK-244c: the place's payment hold lapsed before the payment was made or marked. */
  | 'hold_expired'
  /** TASK-244c: this deployment cannot take card payments (Stripe unconfigured). */
  | 'payments_unavailable'
  /** TASK-244c: the payer's payments are frozen (`TS-2`). */
  | 'payments_frozen'
  /**
   * TASK-244h (q1363): publishing a priced division the offline rail can pay
   * needs a saved card for the platform fees billed to the organizer.
   */
  | 'offline_fees_need_card'
  /** TASK-244h (q1363): a fee bill's retries are spent; no priced tournament is published. */
  | 'fee_bill_past_due'
  /** TASK-244h: the organizer's own "pay now" on a fee bill was declined (or no card). */
  | 'fee_bill_declined'
  | 'no_ruleset'
  | 'ruleset_mismatch'
  | 'invalid_settings'
  | 'invalid_format_settings'
  | 'capacity_over_limit'
  | 'divisions_over_limit'
  | 'no_divisions'
  | 'too_few_entries'
  /**
   * TASK-245a (q1374): a USTA draw seeds a power of two entries within
   * `ustaMaxSeeds` (`details.seeded`, `details.max`).
   */
  | 'invalid_seed_count'
  | 'partner_required'
  | 'partner_invalid'
  | 'window_invalid'
  /** TASK-244i (q1367): a published division changes only its name and capacity. */
  | 'division_locked'
  /** TASK-244i (q1367): a division with entries holding places is not removed. */
  | 'division_has_entries'
  /** TASK-244i (q1367): a capacity below the places already held. */
  | 'capacity_below_held'
  /** TASK-244d: the score breaks the frozen ruleset (`details.problem`, `details.game`). */
  | 'invalid_score'
  /** TASK-244d: a match cannot be scored, called or scheduled before both entries are known. */
  | 'match_not_ready'
  /** TASK-244d: the side that reported a score cannot confirm or dispute it. */
  | 'own_report'
  /** TASK-244d: the report confirmed itself (`tournament.score_confirm_hours`) before the dispute. */
  | 'confirm_window_closed'
  /**
   * TASK-244d (q1370): the correction is recorded, but a match it would change had
   * started; nothing advances until a director rules (`details.affectedMatchIds`).
   */
  | 'ruling_required'
  /** TASK-244d (`TRN-6`): a court or time clash, a player short of rest, or out of stage order. */
  | 'schedule_conflict'
  /** TASK-246 (q1383): a team registration names its team; only a team division takes a name. */
  | 'team_name_required'
  | 'team_name_invalid'
  /** TASK-246 (q1383): the roster has its most players (`rosterMax`) or coaches (`coachesMax`). */
  | 'roster_full'
  | 'coaches_full'
  /** TASK-246 (q1383): not a team entry, the account is already on it, or the captain. */
  | 'roster_invalid'
  /** TASK-246 (q1385): a work team that is not a standing entry of the match's division. */
  | 'work_team_invalid'
  /** TASK-247: the act is an aggregate division's (golf, bowling) and this one draws matches. */
  | 'not_aggregate'
  /** TASK-247 (q1388): a golf division's cards need its course (par, stroke index, ratings). */
  | 'course_required'
  | 'invalid_course'
  /** TASK-247: a card's numbers break the frozen ruleset (`details.problem`). */
  | 'invalid_scorecard'
  /** TASK-247: the card (or the stepladder) moved since it was read; read it again. */
  | 'scorecard_stale'
  /** TASK-247 (q1389, q1393): a start list the rules or the request cannot place. */
  | 'start_list_invalid'
  /** TASK-247 (q1394): the stepladder is seeded once, from a complete qualifying leaderboard. */
  | 'stepladder_exists'
  | 'stepladder_not_ready'
  /** TASK-247 (q1394): a stepladder game with equal totals names its roll-off winner. */
  | 'invalid_stepladder_game'
  /** TASK-248 (q1396): the act is a Swiss division's and this one is not Swiss. */
  | 'not_swiss'
  /** TASK-248 (q1396): a round is paired only once the one before is final, and only so many. */
  | 'swiss_round_not_ready'
  /** TASK-248 (q1400): a circuit request the rules refuse (`details.problem`). */
  | 'invalid_circuit'
  /** TASK-248 (q1401): the venue league is not the organizer's, or cannot be read here. */
  | 'venue_league_invalid'
  /** TASK-248 (q1402): a replay batch or a resolution that is not well formed. */
  | 'invalid_offline_score'
  /** TASK-248 (q1402): a queued score already resolved, or not a conflict. */
  | 'offline_score_closed'
  /** TASK-247b (q1408): the act is a golf match-play match's and this one is not. */
  | 'not_match_play'
  /** TASK-247b (q1412): the course cannot be asked (no tee sheet, no start list, the switch off). */
  | 'venue_hold_invalid'
  /** TASK-247b (q1412): this round already has a request the course has not refused. */
  | 'venue_hold_exists'
  /** TASK-248a (q1420): the act is a rotating-partner division's and this one is not. */
  | 'not_rotating'
  /** TASK-248a (q1420): a round is generated only once the one before is final, and only so many. */
  | 'rotating_round_not_ready'
  /** TASK-248b (q1426): a league week a stop cannot name (`details.problem`). */
  | 'league_week_invalid'
  /** TASK-248b (q1426): a stop's match off its league week's courts or window (`details.problems`). */
  | 'league_week_conflict'
  /** TASK-248b (q1426): the league week a stop names is not booked, or cannot be read here. */
  | 'league_week_unavailable'
  /** TASK-245b (q1441): the act is a table tennis team tie's and this match is not one. */
  | 'not_team_tie'
  /**
   * TASK-245b (q1441, q1442): a rubber the tie cannot take now (`details.problem`:
   * `rubber_after_clinch`, `rubber_out_of_order`, `rubber_recorded`).
   */
  | 'tie_rubber_refused'
  /** TASK-248d (q1451, q1452): a rating body's file asked of a sport it is not for. */
  | 'export_unavailable';

const NOT_FOUND: ReadonlySet<TournamentRefusal> = new Set(['not_found']);
const CONFLICT: ReadonlySet<TournamentRefusal> = new Set([
  'transition',
  'registration_closed',
  'already_entered',
  'offer_expired',
  'invite_expired',
  'hold_expired',
  'division_locked',
  'division_has_entries',
  'match_not_ready',
  'own_report',
  'confirm_window_closed',
  'ruling_required',
  'schedule_conflict',
  'scorecard_stale',
  'stepladder_exists',
  'stepladder_not_ready',
  'swiss_round_not_ready',
  'offline_score_closed',
  'venue_hold_exists',
  'rotating_round_not_ready',
  'league_week_conflict',
  'league_week_unavailable',
  'tie_rubber_refused',
]);

export class TournamentRejectedError extends Error {
  constructor(
    readonly reason: TournamentRefusal,
    message: string,
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'TournamentRejectedError';
  }
}

/** The HTTP exception a refusal answers with. */
export function httpErrorOf(error: TournamentRejectedError): Error {
  if (error.reason === 'capability') {
    // `RequiresGuard`'s shape, so a client renders a service-side refusal the same way.
    return new ForbiddenException({ message: error.message, ...error.details });
  }
  const body = { message: error.message, reason: error.reason, ...error.details };
  if (NOT_FOUND.has(error.reason)) return new NotFoundException(body);
  if (CONFLICT.has(error.reason)) return new ConflictException(body);
  if (error.reason === 'payments_unavailable') return new ServiceUnavailableException(body);
  return new UnprocessableEntityException(body);
}

/** Run a handler and turn a refusal into its HTTP answer. */
export async function translateTournamentError<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TournamentRejectedError) throw httpErrorOf(error);
    throw error;
  }
}
