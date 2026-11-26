'use client';

/**
 * A match and what its viewer may do with it (TASK-244e · `TRN-1`, `TRN-9`;
 * the TASK-244d API, PRD §12 q1370).
 *
 * `MatchPanel` draws one `TournamentMatchDetailView`: the two sides, its
 * court and time in the tournament's zone, its status and score, and the
 * controls the view's own `viewer` flags allow — never a rule restated here:
 *
 * - a player (and, in the console, staff) **enters the score**: games as pairs
 *   of points, the outcome (played, forfeit, retired, walkover) and, when it
 *   was not played to the end, the winner;
 * - the other side **confirms** it or **disputes** it with a reason;
 * - in the organizer console (`console`): **schedule** (a court, a date and a
 *   time in the tournament's zone — two boxes, not `datetime-local`, which
 *   Linux WebKit refuses to submit, q1211), **call** and **start**, **rule** on
 *   a reported or disputed match, **correct** a final result with a reason,
 *   and **uphold** or **reject** a correction that waits for a ruling. When a
 *   correction is answered `ruling_required`, the matches it would change are
 *   named under the form with the two decisions beside them.
 *
 * Every write mints its Idempotency-Key at the press and keeps it for a retry
 * of a refused press (the API releases a key on a refusal), and refreshes the
 * page on success. A refusal is worded in place and the boxes keep what was
 * typed (`useKeptForm`).
 */

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import {
  GAME_SCORE_MAX,
  MATCH_OUTCOMES,
  TOURNAMENT_COURT_LABEL_MAX,
  isoToZonedLocal,
  type MatchSide,
  type TournamentMatchDetailView,
} from '@jeiger/contracts';

import { answerMatch, runMatch, scheduleMatch, scoreMatch } from '@/actions/tournament.actions';
import type { ActionResult } from '@/actions/action-result';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm, type KeptFormAction } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import {
  affectedMatchIdsOf,
  conflictsOf,
  gameBoxName,
  scoreText,
  sideName,
  winnerSideOf,
} from '@/lib/tournament-scoring';

export interface MatchPanelProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly match: TournamentMatchDetailView;
  /** The tournament's IANA zone: courts and times are read and written in it. */
  readonly timezone: string;
  /** How many game rows a score form draws (`gameBoxesFor`). */
  readonly gameBoxes: number;
  /** Every match of the tournament the viewer can read, by id, named for a sentence. */
  readonly matchNames: Readonly<Record<string, string>>;
  /** The organizer console: staff controls are drawn; on the public page only a player's. */
  readonly console?: boolean;
}

/* ---------------------------------------------------------------- shared */

/** Refresh once a same-page write succeeds. */
function useRefreshOnSuccess(result: ActionResult<null> | undefined): void {
  const router = useRouter();
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
}

/**
 * A kept form whose press carries an Idempotency-Key, minted at the press and
 * kept until the write succeeds, so a retry of a refused press is the same press.
 */
function useKeyedForm(action: KeptFormAction<null>): ReturnType<typeof useKeptForm<null>> {
  const key = useRef<string | null>(null);
  const form = useKeptForm(async (previous: ActionResult<null> | undefined, data: FormData) => {
    key.current ??= crypto.randomUUID();
    data.set('idempotencyKey', key.current);
    const result = await action(previous, data);
    if (result.ok) key.current = null;
    return result;
  });
  useRefreshOnSuccess(form.result);
  return form;
}

/** The sentence for one box, worded by this component (`tournaments.scoring.fieldErrors`). */
function useBoxError(
  result: ActionResult<null> | undefined,
): (path: string, sentence: string) => string | undefined {
  return (path, sentence) =>
    result !== undefined && !result.ok && result.fieldErrors.some((error) => error.path === path)
      ? sentence
      : undefined;
}

function Hidden({
  csrf,
  tournamentId,
  matchId,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly matchId: string;
}): React.JSX.Element {
  return (
    <>
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="matchId" value={matchId} />
    </>
  );
}

/* ----------------------------------------------------------------- panel */

export function MatchPanel(props: MatchPanelProps): React.JSX.Element {
  const { match, timezone, matchNames } = props;
  const staff = props.console === true;
  const t = useTranslations('tournaments.scoring');
  const tStatus = useTranslations('tournaments.draw.status');
  const locale = useLocale();
  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));

  const nameA = sideName(match, 'a') ?? t('toBeDecided');
  const nameB = sideName(match, 'b') ?? t('toBeDecided');
  const winner = winnerSideOf(match);
  const { viewer } = match;
  const label = matchNames[match.id] ?? match.divisionName;

  return (
    <article
      aria-label={t('matchLabel', { match: label })}
      className="flex flex-col gap-3 rounded-md border border-border bg-surface p-4 text-sm"
      data-testid="tournament-match-panel"
      data-match-id={match.id}
      data-status={match.status}
    >
      <div className="flex flex-col gap-1">
        <p className="text-xs text-foreground-muted">{label}</p>
        <p className="flex flex-wrap items-center gap-2">
          <span className={winner === 'a' ? 'font-semibold' : undefined}>{nameA}</span>
          <span className="text-foreground-muted">{t('versus')}</span>
          <span className={winner === 'b' ? 'font-semibold' : undefined}>{nameB}</span>
          <Badge size="sm" data-testid="match-status">
            {tStatus(match.status)}
          </Badge>
        </p>
        <p className="text-foreground-muted" data-testid="match-when">
          {match.courtLabel === null && match.scheduledAt === null
            ? t('notScheduled')
            : t('courtAt', {
                court: match.courtLabel ?? t('noCourt'),
                at: match.scheduledAt === null ? t('noTime') : when(match.scheduledAt),
              })}
        </p>
        {match.workEntry === undefined ? null : (
          <p className="text-foreground-muted" data-testid="match-work-team">
            {t('workTeam', { name: match.workEntry.displayName })}
          </p>
        )}
        {match.games.length > 0 ? (
          <p data-testid="match-score">
            {match.status === 'final'
              ? t('finalScore', {
                  score: scoreText(match.games),
                  winner: winner === 'a' ? nameA : winner === 'b' ? nameB : t('toBeDecided'),
                })
              : t('reportedScore', { score: scoreText(match.games) })}
            {match.outcome !== null && match.outcome !== 'played'
              ? ` (${t(`outcome.${match.outcome}`)})`
              : null}
          </p>
        ) : match.status === 'final' && winner !== null ? (
          <p data-testid="match-score">
            {t('finalNoGames', {
              winner: winner === 'a' ? nameA : nameB,
              outcome: t(`outcome.${match.outcome ?? 'played'}`),
            })}
          </p>
        ) : null}
        {match.status === 'awaiting_confirmation' && match.confirmDueAt !== null ? (
          <p className="text-xs text-foreground-muted">
            {viewer.side !== null && viewer.side === match.reportedBySide
              ? t('waitingForOther', { at: when(match.confirmDueAt) })
              : t('confirmBy', { at: when(match.confirmDueAt) })}
          </p>
        ) : null}
        {match.status === 'disputed' ? (
          <p className="text-xs text-foreground-muted">{t('disputedNote')}</p>
        ) : null}
        {match.rulingRequired ? (
          <p className="text-xs text-foreground-muted">{t('rulingRequiredNote')}</p>
        ) : null}
      </div>

      {staff && viewer.canSchedule ? <ScheduleForm {...props} /> : null}
      {staff && (viewer.canCall || viewer.canStart) ? <RunForm {...props} /> : null}
      {viewer.canReport && (viewer.side !== null || staff) ? (
        viewer.side !== null ? (
          <ScoreForm {...props} mode="report" nameA={nameA} nameB={nameB} />
        ) : (
          <details className="flex flex-col gap-2">
            <summary className="cursor-pointer font-semibold">{t('enterAsStaff')}</summary>
            <ScoreForm {...props} mode="report" nameA={nameA} nameB={nameB} />
          </details>
        )
      ) : null}
      {viewer.canConfirm || viewer.canDispute ? <AnswerForms {...props} /> : null}
      {staff &&
      viewer.canRule &&
      (match.status === 'awaiting_confirmation' || match.status === 'disputed') ? (
        <details className="flex flex-col gap-2">
          <summary className="cursor-pointer font-semibold">{t('rule')}</summary>
          <ScoreForm {...props} mode="ruling" nameA={nameA} nameB={nameB} />
        </details>
      ) : null}
      {staff && viewer.canRule && match.rulingRequired ? (
        <CorrectionDecisionForm {...props} affected={[]} />
      ) : null}
      {staff && viewer.canCorrect ? (
        <details className="flex flex-col gap-2">
          <summary className="cursor-pointer font-semibold">{t('correct')}</summary>
          <ScoreForm {...props} mode="correction" nameA={nameA} nameB={nameB} />
        </details>
      ) : null}
    </article>
  );
}

/* ----------------------------------------------------------------- score */

type ScoreMode = 'report' | 'ruling' | 'correction';

function ScoreForm(
  props: MatchPanelProps & {
    readonly mode: ScoreMode;
    readonly nameA: string;
    readonly nameB: string;
  },
): React.JSX.Element {
  const { csrf, tournamentId, match, gameBoxes, mode, nameA, nameB } = props;
  const t = useTranslations('tournaments.scoring');
  const form = useKeyedForm(scoreMatch);
  const boxError = useBoxError(form.result);
  const failed = form.result !== undefined && !form.result.ok ? form.result : undefined;
  const affected =
    failed?.code === 'tournament:ruling_required' ? affectedMatchIdsOf(failed.details) : [];

  const formLabel = t(`scoreForm.${mode}`, { match: props.matchNames[match.id] ?? '' });
  return (
    <div className="flex flex-col gap-3">
      <form
        action={form.formProps.action}
        onSubmit={form.formProps.onSubmit}
        className="flex flex-col gap-3"
        aria-label={formLabel}
        data-testid={`match-score-form-${mode}`}
      >
        <Hidden csrf={csrf} tournamentId={tournamentId} matchId={match.id} />
        <input type="hidden" name="mode" value={mode} />
        <fieldset className="flex flex-col gap-2">
          <legend className="type-label">{t('games')}</legend>
          <p className="text-xs text-foreground-muted">{t('gamesHint')}</p>
          {Array.from({ length: gameBoxes }, (_, game) => (
            <div key={game} className="flex flex-wrap items-end gap-2">
              {(['a', 'b'] as const satisfies readonly MatchSide[]).map((side) => (
                <Input
                  key={side}
                  name={gameBoxName(game, side)}
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={GAME_SCORE_MAX}
                  step={1}
                  label={t('gamePoints', { game: game + 1, name: side === 'a' ? nameA : nameB })}
                  containerClassName="w-44"
                  error={boxError(gameBoxName(game, side), t('fieldErrors.points'))}
                />
              ))}
            </div>
          ))}
          {boxError('games', t('fieldErrors.games')) === undefined ? null : (
            <p className="text-sm text-danger">{t('fieldErrors.games')}</p>
          )}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <Select
            name="outcome"
            label={t('outcomeLabel')}
            defaultValue="played"
            options={MATCH_OUTCOMES.map((outcome) => ({
              value: outcome,
              label: t(`outcome.${outcome}`),
            }))}
          />
          <Select
            name="winner"
            label={t('winnerLabel')}
            hint={t('winnerHint')}
            defaultValue=""
            options={[
              { value: '', label: t('winnerFromScore') },
              { value: 'a', label: nameA },
              { value: 'b', label: nameB },
            ]}
          />
        </div>
        {mode === 'report' ? null : (
          <Input
            name="reason"
            label={t('reason')}
            maxLength={500}
            required
            error={boxError('reason', t('fieldErrors.reason'))}
          />
        )}
        <TournamentFormError result={form.result} />
        <div>
          <Button type="submit" loading={form.pending}>
            {t(`scoreSubmit.${mode}`)}
          </Button>
        </div>
      </form>
      {affected.length > 0 ? <CorrectionDecisionForm {...props} affected={affected} /> : null}
    </div>
  );
}

/* --------------------------------------------------------------- answers */

function AnswerForms(props: MatchPanelProps): React.JSX.Element {
  const { csrf, tournamentId, match } = props;
  const t = useTranslations('tournaments.scoring');
  const confirm = useKeyedForm(answerMatch);
  const dispute = useKeyedForm(answerMatch);
  const boxError = useBoxError(dispute.result);
  return (
    <div className="flex flex-col gap-3 border-t border-border pt-3">
      <p>{t('answerIntro', { score: scoreText(match.games) })}</p>
      {match.viewer.canConfirm ? (
        <form
          action={confirm.formProps.action}
          onSubmit={confirm.formProps.onSubmit}
          aria-label={t('confirmLabel')}
          className="flex flex-col gap-2"
        >
          <Hidden csrf={csrf} tournamentId={tournamentId} matchId={match.id} />
          <input type="hidden" name="move" value="confirm" />
          <TournamentFormError result={confirm.result} />
          <div>
            <Button type="submit" loading={confirm.pending}>
              {t('confirm')}
            </Button>
          </div>
        </form>
      ) : null}
      {match.viewer.canDispute ? (
        <form
          action={dispute.formProps.action}
          onSubmit={dispute.formProps.onSubmit}
          aria-label={t('disputeLabel')}
          className="flex flex-col gap-2"
        >
          <Hidden csrf={csrf} tournamentId={tournamentId} matchId={match.id} />
          <input type="hidden" name="move" value="dispute" />
          <Input
            name="reason"
            label={t('disputeReason')}
            maxLength={500}
            required
            error={boxError('reason', t('fieldErrors.reason'))}
          />
          <TournamentFormError result={dispute.result} />
          <div>
            <Button type="submit" variant="secondary" loading={dispute.pending}>
              {t('dispute')}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}

/** Uphold or reject a correction that waits for a ruling; `affected` names the started matches. */
function CorrectionDecisionForm(
  props: MatchPanelProps & { readonly affected: readonly string[] },
): React.JSX.Element {
  const { csrf, tournamentId, match, affected, matchNames } = props;
  const t = useTranslations('tournaments.scoring');
  const form = useKeyedForm(answerMatch);
  const boxError = useBoxError(form.result);
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('decideCorrectionLabel')}
      className="flex flex-col gap-2 border-t border-border pt-3"
      data-testid="match-correction-decision"
    >
      <Hidden csrf={csrf} tournamentId={tournamentId} matchId={match.id} />
      <p>{t('correctionWaits')}</p>
      {affected.length === 0 ? null : (
        <>
          <p>{t('affectedIntro')}</p>
          <ul className="list-disc pl-5" data-testid="match-affected">
            {affected.map((id) => (
              <li key={id}>{matchNames[id] ?? t('anotherMatch')}</li>
            ))}
          </ul>
        </>
      )}
      <Input
        name="reason"
        label={t('decisionReason')}
        maxLength={500}
        required
        error={boxError('reason', t('fieldErrors.reason'))}
      />
      <TournamentFormError result={form.result} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="move" value="uphold" disabled={form.pending}>
          {t('uphold')}
        </Button>
        <Button
          type="submit"
          name="move"
          value="reject"
          variant="secondary"
          disabled={form.pending}
        >
          {t('reject')}
        </Button>
      </div>
    </form>
  );
}

/* ----------------------------------------------------------- the console */

function ScheduleForm(props: MatchPanelProps): React.JSX.Element {
  const { csrf, tournamentId, match, timezone, matchNames } = props;
  const t = useTranslations('tournaments.scoring');
  const form = useKeptForm(scheduleMatch);
  useRefreshOnSuccess(form.result);
  const boxError = useBoxError(form.result);
  const local =
    match.scheduledAt === null ? undefined : isoToZonedLocal(match.scheduledAt, timezone);
  const failed = form.result !== undefined && !form.result.ok ? form.result : undefined;
  const conflicts =
    failed?.code === 'tournament:schedule_conflict' ? conflictsOf(failed.details) : [];
  const nameOf = (id: string): string =>
    id === match.id ? t('thisMatch') : (matchNames[id] ?? t('anotherMatch'));

  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('scheduleLabel', { match: matchNames[match.id] ?? '' })}
      className="flex flex-col gap-2 border-t border-border pt-3"
      data-testid="match-schedule-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="matchId" value={match.id} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Input
          name="courtLabel"
          label={t('court')}
          defaultValue={match.courtLabel ?? ''}
          maxLength={TOURNAMENT_COURT_LABEL_MAX}
          error={boxError('courtLabel', t('fieldErrors.court'))}
        />
        <Input
          name="date"
          type="date"
          label={t('date')}
          defaultValue={local?.date ?? ''}
          error={boxError('date', t('fieldErrors.when'))}
        />
        <Input name="time" type="time" label={t('time')} defaultValue={local?.time ?? ''} />
      </div>
      <p className="text-xs text-foreground-muted">{t('scheduleHint', { zone: timezone })}</p>
      {conflicts.length === 0 ? (
        <TournamentFormError result={form.result} />
      ) : (
        <div
          role="alert"
          className="rounded-md border border-danger bg-danger-soft px-3 py-2 text-sm text-foreground"
          data-testid="tournament-refusal"
          data-reason="schedule_conflict"
        >
          <p>{t('conflictIntro')}</p>
          <ul className="list-disc pl-5" data-testid="schedule-conflicts">
            {conflicts.map((conflict) => (
              <li key={`${conflict.kind}-${conflict.matchId}-${conflict.otherMatchId}`}>
                {t(`conflict.${conflict.kind}`, {
                  match: nameOf(conflict.matchId),
                  other: nameOf(conflict.otherMatchId),
                })}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <Button type="submit" size="sm" variant="secondary" loading={form.pending}>
          {t('saveSchedule')}
        </Button>
      </div>
    </form>
  );
}

function RunForm(props: MatchPanelProps): React.JSX.Element {
  const { csrf, tournamentId, match } = props;
  const t = useTranslations('tournaments.scoring');
  const form = useKeptForm(runMatch);
  useRefreshOnSuccess(form.result);
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('runLabel')}
      className="flex flex-col gap-2"
    >
      <Hidden csrf={csrf} tournamentId={tournamentId} matchId={match.id} />
      <TournamentFormError result={form.result} />
      <div className="flex flex-wrap gap-2">
        {match.viewer.canCall ? (
          <Button type="submit" size="sm" name="move" value="call" disabled={form.pending}>
            {t('call')}
          </Button>
        ) : null}
        {match.viewer.canStart ? (
          <Button type="submit" size="sm" name="move" value="start" disabled={form.pending}>
            {t('start')}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
