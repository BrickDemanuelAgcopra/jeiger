'use client';

/**
 * A tournament form's refusal, worded by the form (TASK-244e; the TASK-130b
 * rule): a `can()` step is `tournaments.denied.<reason>` (a spent quota with
 * its reset), a module refusal `tournaments.refusal.<reason>`, and anything
 * else the action's own sentence.
 */

import { useTranslations } from 'next-intl';
import { DenyReasonSchema } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { FormError } from '@/components/forms/form-parts';
import { isMatchProblem } from '@/lib/tournament-scoring';

/** Tournament refusals this app words (`tournament.errors.ts`'s list). */
export const TOURNAMENT_REFUSALS = [
  'not_found',
  'transition',
  'registration_closed',
  'already_entered',
  'offer_expired',
  'invite_expired',
  // TASK-244c/244h: paid entry and the organizer's fee bills.
  'rail_unavailable',
  'payee_unpayable',
  'hold_expired',
  'payments_unavailable',
  'payments_frozen',
  'offline_fees_need_card',
  'fee_bill_past_due',
  'fee_bill_declined',
  // TASK-244i: divisions after the draft.
  'division_has_entries',
  'division_locked',
  'capacity_below_held',
  'no_ruleset',
  'ruleset_mismatch',
  'invalid_settings',
  'invalid_format_settings',
  'capacity_over_limit',
  'divisions_over_limit',
  'no_divisions',
  'too_few_entries',
  // TASK-245a (q1374): a USTA draw's seed count.
  'invalid_seed_count',
  'partner_required',
  'partner_invalid',
  'window_invalid',
  // TASK-244d/244e: scoring, confirmation, corrections and courts.
  'invalid_score',
  'match_not_ready',
  'own_report',
  'confirm_window_closed',
  'ruling_required',
  'schedule_conflict',
  // TASK-246: team registration and rosters.
  'team_name_required',
  'roster_full',
  'coaches_full',
  'roster_invalid',
  // TASK-247: golf and bowling cards and the stepladder.
  'not_aggregate',
  'course_required',
  'invalid_course',
  'invalid_scorecard',
  'scorecard_stale',
  'start_list_invalid',
  'stepladder_exists',
  'stepladder_not_ready',
  'invalid_stepladder_game',
  // TASK-248a: rotating-partner rounds, the circuit console and offline-score conflicts.
  'rotating_round_not_ready',
  'invalid_circuit',
  'venue_league_invalid',
  'invalid_offline_score',
  'offline_score_closed',
  // TASK-245b: table tennis team ties.
  'not_team_tie',
  'tie_rubber_refused',
] as const;
type TournamentRefusal = (typeof TOURNAMENT_REFUSALS)[number];

function refusalOf(code: string | undefined): TournamentRefusal | undefined {
  if (code === undefined || !code.startsWith('tournament:')) return undefined;
  const reason = code.slice('tournament:'.length);
  return (TOURNAMENT_REFUSALS as readonly string[]).includes(reason)
    ? (reason as TournamentRefusal)
    : undefined;
}

const ALERT = 'rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground';

export function TournamentFormError<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('tournaments');
  if (result === undefined || result.ok) return null;
  const code = result.code;

  if (code?.startsWith('denied:') === true) {
    const step = DenyReasonSchema.safeParse(code.slice('denied:'.length));
    if (step.success) {
      const resetsAt = result.details?.['resetsAt'];
      return (
        <p role="alert" data-testid="tournament-refusal" data-reason={step.data} className={ALERT}>
          {step.data === 'quota' && resetsAt !== undefined
            ? t('denied.quotaUntil', { at: new Date(resetsAt) })
            : t(`denied.${step.data}`)}
        </p>
      );
    }
  }
  const refusal = refusalOf(code);
  if (refusal !== undefined) {
    // TASK-244e: an impossible score names its problem and, where there is one, the game.
    const problem = result.details?.['problem'];
    const game = Number(result.details?.['game'] ?? Number.NaN);
    const sentence =
      refusal === 'invalid_score' && isMatchProblem(problem)
        ? t(`scoreProblem.${problem}`, { game: Number.isInteger(game) ? game + 1 : 0 })
        : t(`refusal.${refusal}`);
    return (
      <p role="alert" data-testid="tournament-refusal" data-reason={refusal} className={ALERT}>
        {sentence}
      </p>
    );
  }
  if (code === 'validation_failed' && result.fieldErrors.length > 0) {
    return (
      <p role="alert" className={ALERT}>
        {t('fieldErrors.summary')}
      </p>
    );
  }
  return <FormError result={result} />;
}

/** Boxes whose refusal this app words (`tournaments.fieldErrors.<name>`). */
const WORDED_FIELDS = new Set([
  'title',
  'description',
  'region',
  'currency',
  'timezone',
  'startDate',
  'endDate',
  'sport',
  'name',
  'entryKind',
  'format',
  'capacity',
  'pools',
  'qualifiersPerPool',
  'entryFee',
  'seed',
  'account',
  'role',
  'partnerAccount',
  'partnerEmail',
  'rulesetId',
  'reference',
  'confirm',
  'reason',
  // TASK-244e: score and schedule boxes.
  'outcome',
  'winner',
  'games',
  'courtLabel',
  'date',
  'time',
  // TASK-246: a team's name and a roster invitation.
  'teamName',
  'memberAccount',
  // TASK-245b: a team division's tie system.
  'teamTieSystem',
]);

/** The sentence for one box, or `undefined` when the result names nothing there. */
export function useFieldError<T>(
  result: ActionResult<T> | undefined,
): (path: string) => string | undefined {
  const t = useTranslations('tournaments.fieldErrors');
  return (path: string) => {
    if (result === undefined || result.ok) return undefined;
    const hit = result.fieldErrors.find((error) => error.path === path);
    if (hit === undefined) return undefined;
    return WORDED_FIELDS.has(path) ? t(path) : hit.message;
  };
}
