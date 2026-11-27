/**
 * A ruleset's rules as a player reads them (TASK-244e · `TRN-9`; TASK-244i).
 *
 * One component for the three places rules are read: the public page (the
 * frozen `rulesetSnapshot`, q1353), the organizer's draft (the ruleset it names,
 * before publishing freezes it) and the ruleset picker (the one chosen). No
 * `'use client'`: `useTranslations` works in a Server Component too, so the
 * page renders it on the server and the picker on the client.
 *
 * TASK-245: each sport says its own rules — tennis in sets, games and
 * tiebreaks; table tennis in games to its points, always won by two.
 * TASK-246: volleyball in rally sets (the deciding set to its own target),
 * basketball by its variant, periods and 3x3 score limit; both say the roster's
 * bounds and any per-day cap a team plays under.
 */

import { useTranslations } from 'next-intl';
import type { TournamentRulesetSettings } from '@jeiger/contracts';

type Rules = ReturnType<typeof useTranslations<'tournaments.page.rules'>>;

function Row({ term, children }: { readonly term: string; readonly children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-foreground-muted">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function SportRows({
  rules,
  t,
}: {
  readonly rules: TournamentRulesetSettings;
  readonly t: Rules;
}): React.JSX.Element {
  switch (rules.sport) {
    case 'pickleball':
      return (
        <>
          <Row term={t('scoring')}>{t(`scoringKind.${rules.scoring}`)}</Row>
          <Row term={t('games')}>
            {t('bestOf', { games: rules.gamesPerMatch })}
            {rules.finalGamesPerMatch === null
              ? null
              : ` · ${t('finalBestOf', { games: rules.finalGamesPerMatch })}`}
          </Row>
          <Row term={t('pointsToWin')}>
            {t('points', { points: rules.pointsToWin, winBy: rules.winBy })}
            {rules.pointCap === null ? null : ` · ${t('cap', { cap: rules.pointCap })}`}
          </Row>
        </>
      );
    case 'tennis':
      return (
        <>
          <Row term={t('scoring')}>{t(`scoringKind.${rules.scoring}`)}</Row>
          <Row term={t('sets')}>
            {t('bestOfSets', { sets: rules.setsPerMatch })}
            {rules.finalSetsPerMatch === null
              ? null
              : ` · ${t('finalBestOfSets', { sets: rules.finalSetsPerMatch })}`}
          </Row>
          <Row term={t('setFormat')}>
            {t('gamesPerSet', { games: rules.gamesPerSet })}
            {' · '}
            {rules.tiebreakAt === null
              ? t('advantageSet')
              : t('setTiebreak', { at: rules.tiebreakAt, points: rules.tiebreakPoints })}
          </Row>
          {rules.finalSet === 'match_tiebreak' ? (
            <Row term={t('decidingSet')}>
              {t('matchTiebreak', { points: rules.matchTiebreakPoints })}
            </Row>
          ) : null}
        </>
      );
    case 'table_tennis':
      return (
        <>
          <Row term={t('games')}>
            {t('bestOf', { games: rules.gamesPerMatch })}
            {rules.finalGamesPerMatch === null
              ? null
              : ` · ${t('finalBestOf', { games: rules.finalGamesPerMatch })}`}
          </Row>
          <Row term={t('pointsToWin')}>{t('points', { points: rules.pointsToWin, winBy: 2 })}</Row>
        </>
      );
    case 'volleyball':
      return (
        <>
          <Row term={t('sets')}>
            {t('setsBestOf', { sets: rules.setsPerMatch })}
            {rules.finalSetsPerMatch === null
              ? null
              : ` · ${t('finalBestOfSets', { sets: rules.finalSetsPerMatch })}`}
          </Row>
          <Row term={t('pointsToWin')}>
            {t('setPoints', { points: rules.pointsPerSet, winBy: rules.winBy })}
            {rules.setsPerMatch > 1
              ? ` · ${t('decidingSetPoints', { points: rules.decidingSetPoints })}`
              : null}
            {rules.pointCap === null ? null : ` · ${t('setCap', { cap: rules.pointCap })}`}
            {rules.decidingSetCap === null
              ? null
              : ` · ${t('decidingCap', { cap: rules.decidingSetCap })}`}
          </Row>
          <TeamRows rules={rules} t={t} />
        </>
      );
    case 'basketball':
      return (
        <>
          <Row term={t('variant')}>
            {t(`variantKind.${rules.variant}`)}
            {' · '}
            {t('periods', { periods: rules.periods, minutes: rules.periodMinutes })}
            {rules.scoreLimit === null
              ? null
              : ` · ${t('scoreLimit', { limit: rules.scoreLimit })}`}
          </Row>
          {rules.differentialCap === null ? null : (
            <Row term={t('differentialCap')}>
              {t('differentialCapValue', { cap: rules.differentialCap })}
            </Row>
          )}
          <TeamRows rules={rules} t={t} />
        </>
      );
    // TASK-247 (q1387–q1394): golf and bowling play no matches — a round's card feeds
    // leaderboards, and every handicap is applied to a number the player entered.
    case 'golf':
      return (
        <>
          <Row term={t('round')}>
            {t('holesRounds', { holes: rules.holes, rounds: rules.rounds })}
          </Row>
          <Row term={t('competitions')}>
            {rules.competitions
              .map((competition) => t(`competitionKind.${competition}`))
              .join(' · ')}
          </Row>
          <Row term={t('allowances')}>
            {t('allowanceValues', {
              net: rules.strokeNetAllowancePercent,
              stableford: rules.stablefordAllowancePercent,
            })}
            {rules.scrambleTeamSize === null
              ? null
              : ` · ${t('scrambleAllowances', {
                  players: rules.scrambleTeamSize,
                  percents: rules.scrambleAllowancePercents.join('/'),
                })}`}
            {rules.fourBallStrokeAllowancePercent === undefined
              ? null
              : ` · ${t('fourBallStrokeAllowance', {
                  percent: rules.fourBallStrokeAllowancePercent,
                })}`}
          </Row>
          <Row term={t('countback')}>
            {rules.countbackHoles.length === 0
              ? t('countbackNone')
              : t('countbackHoles', { holes: rules.countbackHoles.join(', ') })}
          </Row>
          <Row term={t('starts')}>
            {rules.startTypes.map((start) => t(`startKind.${start}`)).join(' · ')}
          </Row>
          <Row term={t('handicapIndex')}>{t('handicapIndexEntered')}</Row>
        </>
      );
    case 'bowling':
      return (
        <>
          <Row term={t('series')}>
            {t('gamesRounds', { games: rules.gamesPerRound, rounds: rules.rounds })}
          </Row>
          <Row term={t('bowlingScoring')}>
            {rules.scoring === 'scratch'
              ? t('scratch')
              : t('handicapFormula', {
                  percent: rules.handicapPercent,
                  basis: rules.handicapBasis,
                })}
            {rules.scoring === 'handicap' && rules.handicapCap !== null
              ? ` · ${t('handicapCap', { cap: rules.handicapCap })}`
              : null}
          </Row>
          {rules.scoring === 'handicap' ? (
            <Row term={t('averageRule')}>
              {t('averageGames', { games: rules.minimumAverageGames })}
              {' · '}
              {rules.assignedAverage === null
                ? t('noAverageScratch')
                : t('noAverageAssigned', { average: rules.assignedAverage })}
            </Row>
          ) : null}
          {rules.bakerPlayers === null ? null : (
            <Row term={t('baker')}>{t('bakerPlayers', { players: rules.bakerPlayers })}</Row>
          )}
          {rules.stepladderFinalists === null ? null : (
            <Row term={t('stepladder')}>
              {t('stepladderFinalists', { finalists: rules.stepladderFinalists })}
            </Row>
          )}
        </>
      );
  }
}

/** A team sport's roster bounds and per-day cap (TASK-246). */
function TeamRows({
  rules,
  t,
}: {
  readonly rules: Extract<TournamentRulesetSettings, { sport: 'volleyball' | 'basketball' }>;
  readonly t: Rules;
}): React.JSX.Element {
  return (
    <Row term={t('roster')}>
      {t('rosterSize', { min: rules.rosterMin, max: rules.rosterMax, coaches: rules.coachesMax })}
      {rules.maxMatchesPerDay === null ? null : ` · ${t('perDay', { n: rules.maxMatchesPerDay })}`}
    </Row>
  );
}

export function RulesetSummary({
  rules,
  testId = 'tournament-rules',
}: {
  readonly rules: TournamentRulesetSettings;
  readonly testId?: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.page.rules');
  return (
    <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2" data-testid={testId}>
      <SportRows rules={rules} t={t} />
      <Row term={t('matchLength')}>{t('minutes', { minutes: rules.matchMinutes })}</Row>
    </dl>
  );
}
