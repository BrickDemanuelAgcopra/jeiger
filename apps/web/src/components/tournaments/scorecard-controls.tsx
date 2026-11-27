'use client';

/**
 * Entering a golf or bowling card (TASK-247 · `TRN-10`; PRD §12 q1387–q1394).
 *
 * One form per card the viewer may record (`canRecord`: staff, or a player of
 * the entry while the tournament runs): a box per hole or game (empty = not
 * entered yet; in golf `0` is "no score returned"), and per player the
 * handicap **as entered** — a Handicap Index with its source and date, or a
 * bowling average with its games (JEIGER never issues either, q1356). The
 * card's version travels with it, so a card somebody else saved since is
 * refused (`scorecard_stale`) and the page is read again.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';
import type { TournamentScorecardView, TournamentScorecardsView } from '@jeiger/contracts';

import { recordScorecard } from '@/actions/tournament.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { TournamentFormError } from '@/components/tournaments/tournament-form-error';
import { recordableCards } from '@/lib/tournament-scorecards';

export interface ScorecardPanelProps {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly cards: TournamentScorecardsView;
  /** The tournament's zone: a tee time or a squad is read where it is played. */
  readonly timezone: string;
}

const BOX = 'w-16';

function CardForm({
  csrf,
  tournamentId,
  view,
  card,
  timezone,
}: {
  readonly csrf: string;
  readonly tournamentId: string;
  readonly view: TournamentScorecardsView;
  readonly card: TournamentScorecardView;
  readonly timezone: string;
}): React.JSX.Element {
  const t = useTranslations('tournaments.scorecard');
  const locale = useLocale();
  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const router = useRouter();
  const form = useKeptForm(recordScorecard);
  useEffect(() => {
    if (form.result?.ok === true) router.refresh();
  }, [form.result, router]);
  const golf = view.sport === 'golf';
  // TASK-247b (q1411): a summed team's card holds every member's series, member by member.
  const summed = view.teamFormat === 'summed';
  // TASK-247c (q1415): a four-ball side's card holds both partners' holes, partner by partner.
  const fourBall = golf && view.fourBall === true;
  const total = summed || fourBall ? view.slots * view.players : view.slots;
  const slots = Array.from({ length: total }, (_, index) => index);
  const players = Array.from({ length: view.players }, (_, index) => index);
  const label = t('cardLabel', { name: card.displayName, round: card.round });
  return (
    <form
      {...form.formProps}
      aria-label={label}
      className="flex flex-col gap-3"
      data-testid="scorecard-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="tournamentId" value={tournamentId} />
      <input type="hidden" name="divisionId" value={view.divisionId} />
      <input type="hidden" name="entryId" value={card.entryId} />
      <input type="hidden" name="round" value={card.round} />
      <input type="hidden" name="sport" value={view.sport} />
      <input type="hidden" name="version" value={card.version} />
      <input type="hidden" name="slots" value={total} />
      <input type="hidden" name="players" value={view.players} />
      <h5 className="type-label">{label}</h5>
      {card.startsAt === null ? null : (
        <p className="text-xs text-foreground-muted">
          {golf
            ? t('teeAt', { at: when(card.startsAt), hole: card.startHole ?? 1 })
            : t('squadAt', {
                at: when(card.startsAt),
                squad: card.squad ?? 1,
                lane: card.lane ?? 1,
              })}
        </p>
      )}
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm">{golf ? t('holes') : t('games')}</legend>
        <p className="text-xs text-foreground-muted">{golf ? t('holesHint') : t('gamesHint')}</p>
        {summed ? <p className="text-xs text-foreground-muted">{t('summedHint')}</p> : null}
        {fourBall ? <p className="text-xs text-foreground-muted">{t('fourBallHint')}</p> : null}
        <div className="flex flex-wrap gap-2">
          {slots.map((index) => {
            const id = `${card.entryId}-${String(card.round)}-score-${String(index)}`;
            return (
              <div key={index} className="flex flex-col gap-1">
                <label htmlFor={id} className="text-xs">
                  {fourBall
                    ? t('partnerHole', {
                        partner: Math.floor(index / view.slots) + 1,
                        n: (index % view.slots) + 1,
                      })
                    : golf
                      ? t('hole', { n: index + 1 })
                      : summed
                        ? t('memberGame', {
                            member: Math.floor(index / view.slots) + 1,
                            n: (index % view.slots) + 1,
                          })
                        : t('game', { n: index + 1 })}
                </label>
                <Input
                  id={id}
                  name={`score-${String(index)}`}
                  inputMode="numeric"
                  className={BOX}
                  defaultValue={card.scores[index] ?? ''}
                />
              </div>
            );
          })}
        </div>
      </fieldset>
      {players.map((index) => {
        const golfer = card.golfPlayers[index];
        const bowler = card.bowlingPlayers[index];
        const prefix = `${card.entryId}-${String(card.round)}-p${String(index)}`;
        return (
          <fieldset key={index} className="flex flex-wrap gap-3">
            <legend className="text-sm">{t('player', { n: index + 1 })}</legend>
            {golf ? (
              <>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-index`} className="text-xs">
                    {t('handicapIndex')}
                  </label>
                  <Input
                    id={`${prefix}-index`}
                    name={`index-${String(index)}`}
                    inputMode="decimal"
                    className="w-24"
                    defaultValue={golfer?.handicapIndex ?? ''}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-source`} className="text-xs">
                    {t('source')}
                  </label>
                  <Input
                    id={`${prefix}-source`}
                    name={`source-${String(index)}`}
                    className="w-32"
                    defaultValue={golfer?.source ?? ''}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-date`} className="text-xs">
                    {t('date')}
                  </label>
                  <Input
                    id={`${prefix}-date`}
                    name={`date-${String(index)}`}
                    type="date"
                    defaultValue={golfer?.date ?? ''}
                  />
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-average`} className="text-xs">
                    {t('average')}
                  </label>
                  <Input
                    id={`${prefix}-average`}
                    name={`average-${String(index)}`}
                    inputMode="numeric"
                    className="w-24"
                    defaultValue={bowler?.average ?? ''}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor={`${prefix}-averageGames`} className="text-xs">
                    {t('averageGames')}
                  </label>
                  <Input
                    id={`${prefix}-averageGames`}
                    name={`averageGames-${String(index)}`}
                    inputMode="numeric"
                    className="w-24"
                    defaultValue={bowler?.averageGames ?? ''}
                  />
                </div>
              </>
            )}
          </fieldset>
        );
      })}
      <p className="text-xs text-foreground-muted">
        {golf ? t('enteredIndexNote') : t('enteredAverageNote')}
      </p>
      <TournamentFormError result={form.result} />
      <div>
        <Button type="submit" size="sm" disabled={form.pending}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}

export function ScorecardPanel({
  csrf,
  tournamentId,
  cards,
  timezone,
}: ScorecardPanelProps): React.JSX.Element | null {
  const t = useTranslations('tournaments.scorecard');
  const mine = recordableCards(cards.cards);
  if (mine.length === 0) return null;
  return (
    <section
      aria-label={t('heading')}
      className="flex flex-col gap-4 border-t border-border pt-3"
      data-testid="tournament-scorecards"
    >
      <h4 className="type-label">{t('heading')}</h4>
      {mine.map((card) => (
        <CardForm
          key={`${card.entryId}-${String(card.round)}-${String(card.version)}`}
          csrf={csrf}
          tournamentId={tournamentId}
          view={cards}
          card={card}
          timezone={timezone}
        />
      ))}
    </section>
  );
}
