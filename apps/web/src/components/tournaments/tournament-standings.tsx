/**
 * A division's pool standings (TASK-244e · `TRN-9`; TASK-244d `TRN-8`, PRD §12
 * q1370): one table per pool, from **final** results only, each row with its
 * rank, matches won and lost, games and points, and why it ranks there — the
 * criterion that placed it (`decidedBy`, the one `standingExplanation` words in
 * English on the API) worded in the reader's language. A pool still being played
 * says so — its order can change.
 *
 * No directive: it holds no state, so the public page renders it on the server
 * and the unit test renders it under a provider.
 */

import { useTranslations } from 'next-intl';
import type { TournamentStandingRowView, TournamentStandingsView } from '@jeiger/contracts';

import { poolLetter } from '@/lib/tournament-view';

export interface TournamentStandingsProps {
  readonly divisionName: string;
  /** `null`: the standings could not be read. */
  readonly standings: TournamentStandingsView | null;
}

export function TournamentStandings({
  divisionName,
  standings,
}: TournamentStandingsProps): React.JSX.Element | null {
  const t = useTranslations('tournaments.standings');
  // The API's sentence is English (`standingExplanation`); the page words the
  // same criterion and figures in the reader's language.
  const explain = (row: TournamentStandingRowView): string =>
    t(`explanation.${row.decidedBy ?? 'only'}`, {
      won: row.won,
      lost: row.lost,
      gamesWon: row.gamesWon,
      gamesLost: row.gamesLost,
      pointsFor: row.pointsFor,
      pointsAgainst: row.pointsAgainst,
      difference: `${row.pointsFor - row.pointsAgainst > 0 ? '+' : ''}${String(row.pointsFor - row.pointsAgainst)}`,
    });
  if (standings === null) {
    return <p className="text-sm text-foreground-muted">{t('unreadable')}</p>;
  }
  if (standings.pools.length === 0) return null;
  return (
    <section
      aria-label={t('label', { division: divisionName })}
      className="flex flex-col gap-3"
      data-testid="tournament-standings"
    >
      <h3 className="type-label">{t('heading')}</h3>
      {standings.pools.map((pool) => {
        const caption =
          pool.pool === null
            ? t('caption', { division: divisionName })
            : t('poolCaption', { division: divisionName, pool: poolLetter(pool.pool) });
        return (
          <div
            key={pool.pool ?? 'all'}
            className="flex flex-col gap-2 overflow-x-auto"
            data-testid="standings-pool"
            data-complete={pool.complete ? 'true' : 'false'}
          >
            {pool.pool === null ? null : (
              <h4 className="text-sm font-semibold">
                {t('pool', { pool: poolLetter(pool.pool) })}
              </h4>
            )}
            {pool.complete ? null : <p className="text-xs text-foreground-muted">{t('inPlay')}</p>}
            {pool.rows.length === 0 ? (
              <p className="text-sm text-foreground-muted">{t('none')}</p>
            ) : (
              <table className="w-full min-w-[32rem] text-left text-sm">
                <caption className="sr-only">{caption}</caption>
                <thead className="text-xs text-foreground-muted">
                  <tr>
                    <th scope="col" className="py-1 pr-2">
                      {t('rank')}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {t('entry')}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {t('wonLost')}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {t('games')}
                    </th>
                    <th scope="col" className="py-1 pr-2">
                      {t('points')}
                    </th>
                    <th scope="col" className="py-1">
                      {t('why')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {pool.rows.map((row) => (
                    <tr
                      key={row.entryId}
                      className="border-t border-border align-top"
                      data-testid="standings-row"
                      data-rank={row.rank}
                    >
                      <td className="py-1 pr-2 font-semibold">{row.rank}</td>
                      <td className="py-1 pr-2">{row.displayName}</td>
                      <td className="py-1 pr-2">
                        {t('record', { won: row.won, lost: row.lost, played: row.played })}
                      </td>
                      <td className="py-1 pr-2">
                        {t('pair', { won: row.gamesWon, lost: row.gamesLost })}
                      </td>
                      <td className="py-1 pr-2">
                        {t('pair', { won: row.pointsFor, lost: row.pointsAgainst })}
                      </td>
                      <td className="py-1 text-foreground-muted" data-testid="standings-why">
                        {explain(row)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        );
      })}
    </section>
  );
}
