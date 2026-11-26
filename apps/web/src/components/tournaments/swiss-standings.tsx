'use client';

/**
 * A Swiss division's standings and, for its organizer, the press that pairs
 * the next round (TASK-248 · `TRN-3`; PRD §12 q1396–q1398).
 *
 * The table is the API's (`GET …/swiss`) drawn as read: score, then the
 * division's tie-breaks in its own order (Buchholz, Median-Buchholz,
 * Sonneborn-Berger), each row saying what separated it from the row above.
 * Nothing is ranked here. **Pair round N** is drawn only for the organizer and
 * only while the API says the next round may be paired (`nextRoundReady`);
 * otherwise a sentence says why it waits. A refusal (a match finished in
 * between, or the round already paired) is worded in place.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { TournamentSwissView } from '@jeiger/contracts';

import { pairSwissRound } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';

const TABLE = 'w-full min-w-[28rem] text-left text-sm';
const HEAD = 'py-1 pr-2';

export interface SwissStandingsProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly divisionName: string;
  /** `null`: the standings could not be read. */
  readonly swiss: TournamentSwissView | null;
  /** The viewer organizes the tournament: the pairing press is drawn. */
  readonly canPair: boolean;
}

export function SwissStandings(props: SwissStandingsProps): React.JSX.Element {
  const { divisionName, swiss } = props;
  const t = useTranslations('tournaments.swiss');
  if (swiss === null) {
    return <p className="text-sm text-foreground-muted">{t('unreadable')}</p>;
  }
  const byeNames = swiss.byes.map((bye) =>
    t('byeEntry', { round: bye.round, name: bye.displayName }),
  );
  return (
    <section
      aria-label={t('label', { division: divisionName })}
      className="flex flex-col gap-3"
      data-testid="tournament-swiss"
    >
      <h3 className="type-label">{t('heading')}</h3>
      <p className="text-sm text-foreground-muted" data-testid="swiss-rounds">
        {swiss.complete
          ? t('complete')
          : t('rounds', { paired: swiss.roundsPaired, rounds: swiss.rounds })}{' '}
        {t('byeScore', { score: swiss.byeScore })}
      </p>
      {byeNames.length === 0 ? null : (
        <p className="text-sm text-foreground-muted">{t('byes', { list: byeNames.join('; ') })}</p>
      )}
      {swiss.rows.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">{t('caption', { division: divisionName })}</caption>
            <thead>
              <tr>
                <th scope="col" className={HEAD}>
                  {t('rank')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('entry')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('score')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('played')}
                </th>
                {swiss.tiebreaks.map((tiebreak) => (
                  <th key={tiebreak} scope="col" className={HEAD}>
                    {t(`tiebreak.${tiebreak}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {swiss.rows.map((row) => (
                <tr key={row.entryId} data-testid="swiss-row">
                  <td className={HEAD}>{row.rank}</td>
                  <td className={HEAD}>
                    {row.displayName}
                    {row.withdrawn ? ` (${t('withdrawn')})` : null}
                    {row.decidedBy === null ? null : (
                      <span className="block text-xs text-foreground-muted">
                        {t(`decidedBy.${row.decidedBy}`)}
                      </span>
                    )}
                  </td>
                  <td className={HEAD}>{row.score}</td>
                  <td className={HEAD}>{row.played}</td>
                  {swiss.tiebreaks.map((tiebreak) => (
                    <td key={tiebreak} className={HEAD}>
                      {tiebreak === 'buchholz'
                        ? row.buchholz
                        : tiebreak === 'median_buchholz'
                          ? row.medianBuchholz
                          : row.sonnebornBerger}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {props.canPair && !swiss.complete ? <PairForm {...props} swiss={swiss} /> : null}
    </section>
  );
}

function PairForm({
  csrf,
  tournamentId,
  divisionId,
  divisionName,
  swiss,
}: SwissStandingsProps & { readonly swiss: TournamentSwissView }): React.JSX.Element {
  const t = useTranslations('tournaments.swiss');
  const router = useRouter();
  const form = useKeptForm(pairSwissRound);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  if (!swiss.nextRoundReady) {
    return <p className="text-sm text-foreground-muted">{t('waiting')}</p>;
  }
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('pairLabel', { division: divisionName })}
      className="flex flex-col gap-2"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
      <TournamentFormError result={form.result} />
      <p className="text-xs text-foreground-muted">{t('pairHint')}</p>
      <div>
        <Button type="submit" size="sm" disabled={form.pending}>
          {t('pair', { round: swiss.roundsPaired + 1 })}
        </Button>
      </div>
    </form>
  );
}
