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
  }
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
