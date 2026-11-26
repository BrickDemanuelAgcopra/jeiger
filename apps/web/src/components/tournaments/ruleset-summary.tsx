/**
 * A ruleset's rules as a player reads them (TASK-244e · `TRN-9`; TASK-244i).
 *
 * One component for the three places rules are read: the public page (the
 * frozen `rulesetSnapshot`, q1353), the organizer's draft (the ruleset it names,
 * before publishing freezes it) and the ruleset picker (the one chosen). No
 * `'use client'`: `useTranslations` works in a Server Component too, so the
 * page renders it on the server and the picker on the client.
 */

import { useTranslations } from 'next-intl';
import type { TournamentRulesetSettings } from '@jeiger/contracts';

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
      <div>
        <dt className="text-foreground-muted">{t('scoring')}</dt>
        <dd>{t(`scoringKind.${rules.scoring}`)}</dd>
      </div>
      <div>
        <dt className="text-foreground-muted">{t('games')}</dt>
        <dd>
          {t('bestOf', { games: rules.gamesPerMatch })}
          {rules.finalGamesPerMatch === null
            ? null
            : ` · ${t('finalBestOf', { games: rules.finalGamesPerMatch })}`}
        </dd>
      </div>
      <div>
        <dt className="text-foreground-muted">{t('pointsToWin')}</dt>
        <dd>
          {t('points', { points: rules.pointsToWin, winBy: rules.winBy })}
          {rules.pointCap === null ? null : ` · ${t('cap', { cap: rules.pointCap })}`}
        </dd>
      </div>
      <div>
        <dt className="text-foreground-muted">{t('matchLength')}</dt>
        <dd>{t('minutes', { minutes: rules.matchMinutes })}</dd>
      </div>
    </dl>
  );
}
