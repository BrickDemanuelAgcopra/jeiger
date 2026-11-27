/**
 * A golf or bowling division's leaderboards (TASK-247 · `TRN-3`, `TRN-10`; PRD
 * §12 q1387–q1394), computed by the API from the cards and drawn as read.
 *
 * Golf draws one table per competition the division's cards feed — gross and
 * net stroke play (lower is better, with the total against par), Stableford
 * (points, higher is better), a scramble's gross and net — each saying the
 * allowance applied and that the handicaps are **entered**, never issued by
 * JEIGER (q1356). A tie the countback separated says on how many holes. Bowling
 * draws scratch, handicap and total, then the stepladder once seeded. An entry
 * still playing is listed without a position.
 *
 * No directive: it holds no state, so the public page renders it on the server.
 */

import { useTranslations } from 'next-intl';
import type { TournamentLeaderboardView } from '@jeiger/contracts';

import { toParText } from '@/lib/tournament-scorecards';

const TABLE = 'w-full min-w-[28rem] text-left text-sm';
const HEAD = 'py-1 pr-2';

export function AggregateLeaderboard({
  divisionName,
  leaderboard,
}: {
  readonly divisionName: string;
  /** `null`: the leaderboard could not be read. */
  readonly leaderboard: TournamentLeaderboardView | null;
}): React.JSX.Element {
  const t = useTranslations('tournaments.leaderboard');
  if (leaderboard === null) {
    return <p className="text-sm text-foreground-muted">{t('unreadable')}</p>;
  }
  return (
    <section
      aria-label={t('label', { division: divisionName })}
      className="flex flex-col gap-4"
      data-testid="tournament-leaderboard"
    >
      <h3 className="type-label">{t('heading')}</h3>
      {leaderboard.golf === null ? null : (
        <>
          {leaderboard.golf.course === null ? (
            <p className="text-sm text-foreground-muted">{t('noCourse')}</p>
          ) : (
            <p className="text-sm text-foreground-muted" data-testid="leaderboard-course">
              {t('course', {
                name: leaderboard.golf.course.name,
                tee: leaderboard.golf.course.tee,
                par: leaderboard.golf.course.par,
                rating: leaderboard.golf.course.courseRating,
                slope: leaderboard.golf.course.slopeRating,
              })}
            </p>
          )}
          <p className="text-xs text-foreground-muted">{t('enteredNote')}</p>
          {leaderboard.golf.competitions.map((board) => (
            <div
              key={board.competition}
              className="flex flex-col gap-2 overflow-x-auto"
              data-testid="leaderboard-competition"
              data-competition={board.competition}
            >
              <h4 className="text-sm font-semibold">
                {t(`competition.${board.competition}`)}
                {board.competition === 'stroke_net' ||
                board.competition === 'stableford' ||
                board.competition === 'four_ball_stroke'
                  ? ` · ${t('allowance', { percent: board.allowancePercent })}`
                  : null}
              </h4>
              {board.rows.length === 0 ? (
                <p className="text-sm text-foreground-muted">{t('none')}</p>
              ) : (
                <table className={TABLE}>
                  <caption className="sr-only">
                    {t('caption', {
                      division: divisionName,
                      competition: t(`competition.${board.competition}`),
                    })}
                  </caption>
                  <thead className="text-xs text-foreground-muted">
                    <tr>
                      <th scope="col" className={HEAD}>
                        {t('position')}
                      </th>
                      <th scope="col" className={HEAD}>
                        {t('entry')}
                      </th>
                      <th scope="col" className={HEAD}>
                        {board.lowerIsBetter ? t('strokes') : t('points')}
                      </th>
                      {board.lowerIsBetter ? (
                        <th scope="col" className={HEAD}>
                          {t('toPar')}
                        </th>
                      ) : null}
                      <th scope="col" className={HEAD}>
                        {t('thru')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {board.rows.map((row) => (
                      <tr key={row.entryId} data-testid="leaderboard-row">
                        <td className={HEAD}>{row.position ?? '–'}</td>
                        <td className={HEAD}>
                          {row.displayName}
                          {row.countback === null ? null : (
                            <span className="block text-xs text-foreground-muted">
                              {t('countback', { holes: row.countback })}
                            </span>
                          )}
                        </td>
                        <td className={HEAD}>{row.total ?? '–'}</td>
                        {board.lowerIsBetter ? (
                          <td className={HEAD}>{toParText(row.toPar)}</td>
                        ) : null}
                        <td className={HEAD}>
                          {row.rounds.map((line) => line.thru).join(' · ') || '0'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          ))}
        </>
      )}
      {leaderboard.bowling === null ? null : (
        <div className="flex flex-col gap-2 overflow-x-auto">
          <p className="text-xs text-foreground-muted">
            {t(`bowlingScoring.${leaderboard.bowling.scoring}`)}
          </p>
          {leaderboard.bowling.teamFormat === 'summed' ? (
            <p className="text-xs text-foreground-muted" data-testid="bowling-summed-note">
              {t('summedNote')}
            </p>
          ) : null}
          {leaderboard.bowling.rows.length === 0 ? (
            <p className="text-sm text-foreground-muted">{t('none')}</p>
          ) : (
            <table className={TABLE}>
              <caption className="sr-only">
                {t('bowlingCaption', { division: divisionName })}
              </caption>
              <thead className="text-xs text-foreground-muted">
                <tr>
                  <th scope="col" className={HEAD}>
                    {t('position')}
                  </th>
                  <th scope="col" className={HEAD}>
                    {t('entry')}
                  </th>
                  <th scope="col" className={HEAD}>
                    {t('scratch')}
                  </th>
                  <th scope="col" className={HEAD}>
                    {t('handicap')}
                  </th>
                  <th scope="col" className={HEAD}>
                    {t('total')}
                  </th>
                  <th scope="col" className={HEAD}>
                    {t('games')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.bowling.rows.map((row) => (
                  <tr key={row.entryId} data-testid="leaderboard-row">
                    <td className={HEAD}>{row.position ?? '–'}</td>
                    <td className={HEAD}>{row.displayName}</td>
                    <td className={HEAD}>{row.scratch}</td>
                    <td className={HEAD}>
                      {row.handicap}
                      <span className="block text-xs text-foreground-muted">
                        {t('perGame', { pins: row.handicapPerGame })}
                      </span>
                    </td>
                    <td className={HEAD}>{row.total}</td>
                    <td className={HEAD}>{row.gamesBowled}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {leaderboard.bowling.stepladder === null ? null : (
            <div className="flex flex-col gap-1" data-testid="leaderboard-stepladder">
              <h4 className="text-sm font-semibold">{t('stepladder')}</h4>
              <ol className="flex flex-col gap-1 text-sm">
                {leaderboard.bowling.stepladder.games.map((game) => {
                  const seeds = leaderboard.bowling?.stepladder?.finalists ?? [];
                  const name = (seed: number): string =>
                    seeds.find((finalist) => finalist.seed === seed)?.displayName ?? '–';
                  return (
                    <li key={game.step}>
                      {t('stepladderGame', {
                        step: game.step,
                        a: name(game.a),
                        b: name(game.b),
                        aPins: game.aPins,
                        bPins: game.bPins,
                        winner: name(game.winner === 'a' ? game.a : game.b),
                      })}
                    </li>
                  );
                })}
              </ol>
              {leaderboard.bowling.stepladder.champion === null ? null : (
                <p className="text-sm font-semibold" data-testid="stepladder-champion">
                  {t('champion', {
                    name:
                      leaderboard.bowling.stepladder.finalists.find(
                        (finalist) => finalist.seed === leaderboard.bowling?.stepladder?.champion,
                      )?.displayName ?? '–',
                  })}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
