'use client';

/**
 * A golf match-play match's card (TASK-247b · `TRN-10`; PRD §12 q1408–q1410).
 *
 * The card as the API computed it: each side's players with the strokes they
 * receive (Appendix C, of the difference from the lowest handicap) and their
 * gross strokes per hole, each hole's winner, and how the match stands — "3 up
 * thru 7", "won 3&2", "won at the 19th", "all square" — never computed here.
 *
 * While the viewer may write it (`canRecord`: staff, or a player of either
 * side, until a result is reported) a form takes each player's Handicap Index
 * **as entered** with its source and date (q1356) and a box per hole; a card
 * that decides the match reports its result, which the other side then
 * confirms like any score. The card's version travels with it, so a card
 * somebody saved since is refused (`scorecard_stale`).
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { TournamentGolfMatchCardView } from '@jeiger/contracts';

import { recordGolfMatchCard } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import { golfHoleBox, golfHoleBoxes, golfMatchStateOf } from '@/lib/tournament-golf-match';

export interface GolfMatchCardProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly card: TournamentGolfMatchCardView;
}

const SIDES = ['a', 'b'] as const;

function CardTable({ card }: { readonly card: TournamentGolfMatchCardView }): React.JSX.Element {
  const t = useTranslations('tournaments.golfMatch');
  const holes = Math.max(card.course?.holes.length ?? 0, card.holes.length);
  const columns = Array.from({ length: holes }, (_, index) => index);
  return (
    <div className="overflow-x-auto">
      <table className="text-xs" data-testid="golf-match-table">
        <caption className="sr-only">{t('tableCaption')}</caption>
        <thead>
          <tr>
            <th scope="col" className="pr-2 text-left">
              {t('player')}
            </th>
            {columns.map((index) => (
              <th key={index} scope="col" className="px-1 text-center">
                {index + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SIDES.flatMap((side) =>
            card.sides[side].players.map((player, index) => (
              <tr key={`${side}-${String(index)}`}>
                <th scope="row" className="pr-2 text-left font-normal">
                  {t('playerRow', {
                    side: card.sides[side].entry?.displayName ?? t(`side.${side}`),
                    n: index + 1,
                    strokes: player.strokes,
                  })}
                </th>
                {columns.map((hole) => (
                  <td key={hole} className="px-1 text-center">
                    {player.holes[hole] ?? '–'}
                  </td>
                ))}
              </tr>
            )),
          )}
          <tr>
            <th scope="row" className="pr-2 text-left">
              {t('holeWinner')}
            </th>
            {columns.map((hole) => {
              const won = card.holes[hole];
              return (
                <td key={hole} className="px-1 text-center">
                  {won === undefined ? '' : t(`hole.${won}`)}
                </td>
              );
            })}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function CardForm({ csrf, tournamentId, card }: GolfMatchCardProps): React.JSX.Element {
  const t = useTranslations('tournaments.golfMatch');
  const router = useRouter();
  const form = useKeptForm(recordGolfMatchCard);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  const players = card.competition === 'four_ball' ? 2 : 1;
  const holes = golfHoleBoxes(card);
  const boxes = Array.from({ length: holes }, (_, index) => index);
  return (
    <form
      {...form.formProps}
      aria-label={t('formLabel')}
      className="flex flex-col gap-3"
      data-testid="golf-match-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="matchId" value={card.matchId} />
      <input type="hidden" name="version" value={card.version} />
      <input type="hidden" name="players" value={players} />
      <input type="hidden" name="holes" value={holes} />
      <p className="text-xs text-foreground-muted">{t('holesHint')}</p>
      {SIDES.map((side) =>
        Array.from({ length: players }, (_, player) => {
          const stored = card.sides[side].players[player];
          const prefix = `${card.matchId}-${side}-${String(player)}`;
          const who = t('playerLegend', {
            side: card.sides[side].entry?.displayName ?? t(`side.${side}`),
            n: player + 1,
          });
          return (
            <fieldset key={`${side}-${String(player)}`} className="flex flex-col gap-2">
              <legend className="text-sm">{who}</legend>
              <div className="flex flex-wrap gap-3">
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-index`} className="text-xs">
                    {t('handicapIndex')}
                  </label>
                  <Input
                    id={`${prefix}-index`}
                    name={`${side}-${String(player)}-index`}
                    inputMode="decimal"
                    className="w-24"
                    defaultValue={stored?.handicapIndex ?? ''}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-source`} className="text-xs">
                    {t('source')}
                  </label>
                  <Input
                    id={`${prefix}-source`}
                    name={`${side}-${String(player)}-source`}
                    className="w-32"
                    defaultValue={stored?.source ?? ''}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-date`} className="text-xs">
                    {t('date')}
                  </label>
                  <Input
                    id={`${prefix}-date`}
                    name={`${side}-${String(player)}-date`}
                    type="date"
                    defaultValue={stored?.date ?? ''}
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {boxes.map((hole) => {
                  const name = golfHoleBox(side, player, hole);
                  return (
                    <div key={hole} className="flex flex-col gap-1">
                      <label htmlFor={`${prefix}-hole-${String(hole)}`} className="text-xs">
                        {t('holeBox', { n: hole + 1 })}
                      </label>
                      <Input
                        id={`${prefix}-hole-${String(hole)}`}
                        name={name}
                        inputMode="numeric"
                        className="w-14"
                        defaultValue={stored?.holes[hole] ?? ''}
                      />
                    </div>
                  );
                })}
              </div>
            </fieldset>
          );
        }),
      )}
      <p className="text-xs text-foreground-muted">{t('enteredIndexNote')}</p>
      <TournamentFormError result={form.result} />
      <div>
        <Button type="submit" size="sm" disabled={form.pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

/** A match's golf card, or nothing for a match that keeps none (card absent). */
export function GolfMatchCard({
  csrf,
  tournamentId,
  card,
}: Omit<GolfMatchCardProps, 'card'> & {
  readonly card: TournamentGolfMatchCardView | undefined;
}): React.JSX.Element | null {
  if (card === undefined) return null;
  return <GolfMatchCardBody csrf={csrf} tournamentId={tournamentId} card={card} />;
}

function GolfMatchCardBody({ csrf, tournamentId, card }: GolfMatchCardProps): React.JSX.Element {
  const t = useTranslations('tournaments.golfMatch');
  const state = golfMatchStateOf(card);
  const leader = state.side === null ? undefined : card.sides[state.side].entry?.displayName;
  return (
    <section
      aria-label={t('heading')}
      className="flex flex-col gap-3 border-t border-border pt-3"
      data-testid="golf-match-card"
    >
      <h4 className="type-label">{t('heading')}</h4>
      <p className="text-sm" data-testid="golf-match-state">
        {t(`state.${state.key}`, { ...state.values, name: leader ?? t('side.a') })}
      </p>
      <p className="text-xs text-foreground-muted">
        {t('allowance', {
          competition: t(`competition.${card.competition}`),
          percent: card.allowancePercent,
        })}{' '}
        {t(`halved.${card.halvedMatch}`)}
      </p>
      {card.course === null ? <p className="text-sm">{t('noCourse')}</p> : null}
      {card.thru > 0 || card.sides.a.players.length > 0 ? <CardTable card={card} /> : null}
      {card.canRecord && card.course !== null ? (
        <CardForm
          key={`${card.matchId}-${String(card.version)}`}
          csrf={csrf}
          tournamentId={tournamentId}
          card={card}
        />
      ) : null}
    </section>
  );
}
