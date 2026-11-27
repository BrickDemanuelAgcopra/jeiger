'use client';

/**
 * Queued scores that met a match which had moved on (TASK-248a · `TRN-6`,
 * `TRN-7`; PRD §12 q1402): the organizer's or a director's list, each with
 * **Apply** (a reason required — the API applies it through the act the
 * match's state takes: a report, a ruling or a correction) and **Dismiss**.
 * Nothing is decided here; a refusal keeps the reason typed.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { TournamentOfflineScoreView } from '@jeiger/contracts';

import { resolveOfflineScore } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError, useFieldError } from '@/components/tournaments/tournament-form-error';

export interface OfflineConflictsProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly timezone: string;
  /** `null`: the list could not be read. */
  readonly conflicts: readonly TournamentOfflineScoreView[] | null;
  /** Match id → its name for a sentence (`matchNamesOf`). */
  readonly matchNames: Readonly<Record<string, string>>;
}

export function OfflineConflicts(props: OfflineConflictsProps): React.JSX.Element {
  const t = useTranslations('tournaments.offlineConflicts');
  return (
    <div className="flex flex-col gap-3" data-testid="offline-conflicts">
      <p className="text-sm text-foreground-muted">{t('intro')}</p>
      {props.conflicts === null ? (
        <p className="text-sm text-foreground-muted">{t('unreadable')}</p>
      ) : props.conflicts.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {props.conflicts.map((score) => (
            <li key={score.id}>
              <ConflictItem {...props} score={score} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ConflictItem({
  csrf,
  tournamentId,
  timezone,
  matchNames,
  score,
}: OfflineConflictsProps & { readonly score: TournamentOfflineScoreView }): React.JSX.Element {
  const t = useTranslations('tournaments.offlineConflicts');
  const locale = useLocale();
  const router = useRouter();
  const form = useKeptForm(resolveOfflineScore);
  const errorFor = useFieldError(form.result);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  const match = matchNames[score.matchId] ?? score.matchId;
  const when = new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: timezone,
  }).format(new Date(score.recordedAt));
  const games = score.report.games.map((game) => `${String(game.a)}–${String(game.b)}`).join(', ');
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('label', { match })}
      className="flex flex-col gap-2 rounded-md border border-border bg-surface p-4 text-sm"
      data-testid="offline-conflict"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="scoreId" value={score.id} />
      <p className="font-semibold">{match}</p>
      <p>
        {t('item', {
          reported: t(`outcome.${score.report.outcome}`),
          when,
          by: score.submittedBy,
        })}
      </p>
      {games.length === 0 ? null : <p>{t('games', { games })}</p>}
      {score.conflict === null ? null : (
        <p className="text-foreground-muted">{t(`conflict.${score.conflict}`)}</p>
      )}
      <Input name="reason" label={t('reason')} maxLength={500} error={errorFor('reason')} />
      <TournamentFormError result={form.result} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="apply" size="sm" disabled={form.pending}>
          {t('apply')}
        </Button>
        <Button
          type="submit"
          name="decision"
          value="dismiss"
          size="sm"
          variant="secondary"
          disabled={form.pending}
        >
          {t('dismiss')}
        </Button>
      </div>
    </form>
  );
}
