'use client';

/**
 * A rotating-partner division's rounds, games of four and individual
 * standings, and, for its organizer, the press that generates the next round
 * (TASK-248a · `TRN-3`; PRD §12 q1399, q1420).
 *
 * Everything is the API's (`GET …/rotating`) drawn as read: each round's games
 * (two partners against two), who sat out, and the table ranked by games won
 * then point difference. Nothing is ranked or paired here. **Generate round N**
 * is drawn only for the organizer and only while the API says the next round
 * may be generated (`nextRoundReady`); otherwise a sentence says why it waits.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { TournamentRotatingGameView, TournamentRotatingView } from '@jeiger/contracts';

import { generateRotatingRound } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';

const TABLE = 'w-full min-w-[28rem] text-left text-sm';
const HEAD = 'py-1 pr-2';

export interface RotatingStandingsProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly divisionId: string;
  readonly divisionName: string;
  /** `null`: the rounds could not be read. */
  readonly rotating: TournamentRotatingView | null;
  /** The viewer organizes the tournament: the generate press is drawn. */
  readonly canGenerate: boolean;
}

function GameLine({ game }: { readonly game: TournamentRotatingGameView }): React.JSX.Element {
  const t = useTranslations('tournaments.rotating');
  const [a1, a2] = game.teamA;
  const [b1, b2] = game.teamB;
  const winners =
    game.winnerSide === 'a' ? game.teamA : game.winnerSide === 'b' ? game.teamB : null;
  return (
    <li className="text-sm" data-testid="rotating-game">
      {t('game', { a: a1.displayName, b: a2.displayName, c: b1.displayName, d: b2.displayName })}
      {game.pointsA === null || game.pointsB === null
        ? null
        : ` · ${t('score', { a: game.pointsA, b: game.pointsB })}`}
      {' · '}
      <span className="text-foreground-muted">{t(`status.${game.status}`)}</span>
      {winners === null ? null : (
        <span className="text-foreground-muted">
          {' · '}
          {t('won', { a: winners[0].displayName, b: winners[1].displayName })}
        </span>
      )}
    </li>
  );
}

export function RotatingStandings(props: RotatingStandingsProps): React.JSX.Element {
  const { divisionName, rotating } = props;
  const t = useTranslations('tournaments.rotating');
  if (rotating === null) {
    return <p className="text-sm text-foreground-muted">{t('unreadable')}</p>;
  }
  return (
    <section
      aria-label={t('label', { division: divisionName })}
      className="flex flex-col gap-3"
      data-testid="tournament-rotating"
    >
      <h3 className="type-label">{t('heading')}</h3>
      <p className="text-sm text-foreground-muted" data-testid="rotating-rounds">
        {rotating.complete
          ? t('complete')
          : t('rounds', { paired: rotating.roundsPaired, rounds: rotating.rounds })}
        {rotating.courts === null ? null : ` ${t('courts', { courts: rotating.courts })}`}
      </p>
      {rotating.schedule.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ol className="flex flex-col gap-3">
          {rotating.schedule.map((round) => (
            <li key={round.round} className="flex flex-col gap-1">
              <h4 className="text-sm font-semibold">{t('round', { round: round.round })}</h4>
              <ul className="flex flex-col gap-1">
                {round.games.map((game) => (
                  <GameLine key={game.matchId} game={game} />
                ))}
              </ul>
              {round.sitOut.length === 0 ? null : (
                <p className="text-xs text-foreground-muted">
                  {t('sitOut', { list: round.sitOut.map((ref) => ref.displayName).join(', ') })}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
      {rotating.rows.length === 0 ? null : (
        <div className="overflow-x-auto">
          <table className={TABLE}>
            <caption className="sr-only">{t('caption', { division: divisionName })}</caption>
            <thead>
              <tr>
                <th scope="col" className={HEAD}>
                  {t('rank')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('player')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('played')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('wonCount')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('pointDifference')}
                </th>
                <th scope="col" className={HEAD}>
                  {t('sitOuts')}
                </th>
              </tr>
            </thead>
            <tbody>
              {rotating.rows.map((row) => (
                <tr key={row.entryId} data-testid="rotating-row">
                  <td className={HEAD}>{row.rank}</td>
                  <td className={HEAD}>
                    {row.displayName}
                    {row.withdrawn ? ` (${t('withdrawn')})` : null}
                  </td>
                  <td className={HEAD}>{row.played}</td>
                  <td className={HEAD}>{row.won}</td>
                  <td className={HEAD}>
                    {row.pointDifference > 0
                      ? `+${String(row.pointDifference)}`
                      : row.pointDifference}
                  </td>
                  <td className={HEAD}>{row.sitOuts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {props.canGenerate && !rotating.complete ? (
        <GenerateForm {...props} rotating={rotating} />
      ) : null}
    </section>
  );
}

function GenerateForm({
  csrf,
  tournamentId,
  divisionId,
  divisionName,
  rotating,
}: RotatingStandingsProps & { readonly rotating: TournamentRotatingView }): React.JSX.Element {
  const t = useTranslations('tournaments.rotating');
  const router = useRouter();
  const form = useKeptForm(generateRotatingRound);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  if (!rotating.nextRoundReady) {
    return <p className="text-sm text-foreground-muted">{t('waiting')}</p>;
  }
  return (
    <form
      action={form.formProps.action}
      onSubmit={form.formProps.onSubmit}
      aria-label={t('generateLabel', { division: divisionName })}
      className="flex flex-col gap-2"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={divisionId} />
      <TournamentFormError result={form.result} />
      <p className="text-xs text-foreground-muted">{t('generateHint')}</p>
      <div>
        <Button type="submit" size="sm" disabled={form.pending}>
          {t('generate', { round: rotating.roundsPaired + 1 })}
        </Button>
      </div>
    </form>
  );
}
