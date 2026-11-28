'use client';

/**
 * A table tennis team tie (TASK-245b · `TRN-7`, `TRN-10`; PRD §12 q1440–q1443).
 *
 * The tie as the API computed it: its rubbers in the order of the division's
 * team system (A v X, B v Y, the doubles pair…), each one's games and winner,
 * which one is next, and which were **not played** because a team had already
 * won a majority — never computed here.
 *
 * While the viewer may record (`canRecord`: staff, or a player of either team,
 * until the tie's result is reported) a form takes the **next** rubber's games,
 * read like a match's (`scoreReportOf`). The rubber that decides the tie reports
 * its result, which the other team confirms like any score (the match panel
 * above it).
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import {
  GAME_SCORE_MAX,
  MATCH_OUTCOMES,
  type MatchSide,
  type TournamentTieView,
} from '@jeiger/contracts';

import { recordTieRubber } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError, useFieldError } from '@/components/tournaments/tournament-form-error';
import { gameBoxName, scoreText } from '@/lib/tournament-scoring';

export interface TeamTieCardProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly tie: TournamentTieView | undefined;
  /** Game boxes a rubber's form draws (the ruleset's longest match). */
  readonly gameBoxes: number;
}

const SIDES = ['a', 'b'] as const satisfies readonly MatchSide[];

function RubberForm({
  csrf,
  tournamentId,
  tie,
  gameBoxes,
  rubber,
}: TeamTieCardProps & {
  readonly tie: TournamentTieView;
  readonly rubber: TournamentTieView['rubbers'][number];
}): React.JSX.Element {
  const t = useTranslations('tournaments.teamTie');
  const tScoring = useTranslations('tournaments.scoring');
  const router = useRouter();
  const form = useKeptForm(recordTieRubber, { resetOnSuccess: true });
  const errorFor = useFieldError(form.result);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  const name = (side: MatchSide): string => tie.sides[side]?.displayName ?? t(`side.${side}`);
  return (
    <form
      {...form.formProps}
      aria-label={t('formLabel', { n: rubber.index + 1 })}
      className="flex flex-col gap-3"
      data-testid="team-tie-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="matchId" value={tie.matchId} />
      <input type="hidden" name="rubber" value={rubber.index} />
      <fieldset className="flex flex-col gap-2">
        <legend className="type-label">
          {t('rubberLegend', { n: rubber.index + 1, a: rubber.a, b: rubber.b })}
        </legend>
        {Array.from({ length: gameBoxes }, (_, game) => (
          <div key={game} className="flex flex-wrap items-end gap-2">
            {SIDES.map((side) => (
              <Input
                key={side}
                name={gameBoxName(game, side)}
                type="number"
                inputMode="numeric"
                min={0}
                max={GAME_SCORE_MAX}
                step={1}
                label={tScoring('gamePoints', { game: game + 1, name: name(side) })}
                containerClassName="w-44"
                error={errorFor(gameBoxName(game, side))}
              />
            ))}
          </div>
        ))}
      </fieldset>
      <div className="grid gap-3 sm:grid-cols-2">
        <Select
          name="outcome"
          label={tScoring('outcomeLabel')}
          defaultValue="played"
          options={MATCH_OUTCOMES.map((outcome) => ({
            value: outcome,
            label: tScoring(`outcome.${outcome}`),
          }))}
        />
        <Select
          name="winner"
          label={tScoring('winnerLabel')}
          hint={tScoring('winnerHint')}
          defaultValue=""
          options={[
            { value: '', label: tScoring('winnerFromScore') },
            { value: 'a', label: name('a') },
            { value: 'b', label: name('b') },
          ]}
        />
      </div>
      <TournamentFormError result={form.result} />
      <div>
        <Button type="submit" loading={form.pending}>
          {t('save', { n: rubber.index + 1 })}
        </Button>
      </div>
    </form>
  );
}

export function TeamTieCard(props: TeamTieCardProps): React.JSX.Element | null {
  const t = useTranslations('tournaments.teamTie');
  const { tie } = props;
  if (tie === undefined) return null;
  const name = (side: MatchSide): string => tie.sides[side]?.displayName ?? t(`side.${side}`);
  const next = tie.rubbers.find((rubber) => rubber.status === 'next');
  return (
    <section
      aria-label={t('heading')}
      className="mt-3 flex flex-col gap-3"
      data-testid="team-tie"
      data-match={tie.matchId}
    >
      <h4 className="type-label">{t('heading')}</h4>
      <p className="text-sm text-foreground-muted">
        {t(`system.${tie.system}`)} ·{' '}
        {tie.stopOnClinch ? t('stopsOnClinch', { needed: tie.needed }) : t('playsAll')}
      </p>
      <p className="text-sm" data-testid="team-tie-state">
        {tie.winner === null
          ? t('standing', { a: name('a'), b: name('b'), wonA: tie.won.a, wonB: tie.won.b })
          : t('won', { name: name(tie.winner), wonA: tie.won.a, wonB: tie.won.b })}
      </p>
      <ol className="flex flex-col gap-1 text-sm">
        {tie.rubbers.map((rubber) => (
          <li
            key={rubber.index}
            data-testid="team-tie-rubber"
            data-status={rubber.status}
            className="flex flex-wrap gap-x-2"
          >
            <span className="font-semibold">
              {t('rubber', { n: rubber.index + 1, a: rubber.a, b: rubber.b })}
            </span>
            <span className="text-foreground-muted">{t(`kind.${rubber.kind}`)}</span>
            <span>
              {rubber.status === 'played' && rubber.winnerSide !== null
                ? t('rubberWon', {
                    name: name(rubber.winnerSide),
                    score: scoreText(rubber.games),
                  })
                : t(`status.${rubber.status}`)}
            </span>
          </li>
        ))}
      </ol>
      {tie.canRecord && next !== undefined ? (
        <RubberForm {...props} tie={tie} rubber={next} />
      ) : null}
    </section>
  );
}
