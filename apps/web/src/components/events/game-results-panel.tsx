'use client';

/**
 * A friendly game's scores on its event page — TASK-262 (`EVT-24`, PRD §12
 * q1486, after Reclub and Playtomic).
 *
 * Every result entered so far, confirmed or waiting; a Confirm button where
 * this viewer may confirm one (somebody else entered it); and, once the game
 * has started and for the people playing, a form for the next result. The
 * server decides both (`mayEnter`, `mayConfirm`); a refusal keeps the boxes.
 */

import { useEffect, useId } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Badge, Button, Icon, Input } from '@jeiger/ui';
import type { GameResultList } from '@jeiger/contracts';

import { confirmGameResult, enterGameResult } from '@/actions/event.actions';
import { EventFormError } from '@/components/events/event-form-error';
import { glassPanel } from '@/components/events/panels';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

export function GameResultsPanel({
  csrf,
  eventId,
  results,
  competitive,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly results: GameResultList;
  readonly competitive: boolean;
}): React.JSX.Element | null {
  const t = useTranslations('events.results');
  if (results.items.length === 0 && !results.mayEnter) return null;
  const nextRound = Math.max(0, ...results.items.map((item) => item.round)) + 1;

  return (
    <section aria-labelledby="results-heading" className={glassPanel()} data-testid="game-results">
      <h2 id="results-heading" className="type-h3">
        {t('heading')}
      </h2>
      <p className="type-caption text-foreground-muted">
        {competitive ? t('competitiveNote') : t('friendlyNote')}
      </p>
      {results.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t('none')}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {results.items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-foreground-muted">{t('round', { round: item.round })}</span>
              <span className="font-medium">
                {item.sides[0].label} {item.score[0]} – {item.score[1]} {item.sides[1].label}
              </span>
              {item.confirmedAt === null ? (
                <Badge size="sm" tone="warning">
                  {t('waiting')}
                </Badge>
              ) : (
                <Badge size="sm" tone="success">
                  {t('confirmed')}
                </Badge>
              )}
              {item.mayConfirm ? (
                <ConfirmButton csrf={csrf} eventId={eventId} resultId={item.id} />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {results.mayEnter ? (
        <EnterForm
          csrf={csrf}
          eventId={eventId}
          round={nextRound}
          players={results.players}
          competitive={competitive}
        />
      ) : null}
    </section>
  );
}

function EnterForm({
  csrf,
  eventId,
  round,
  players,
  competitive,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly round: number;
  readonly players: GameResultList['players'];
  readonly competitive: boolean;
}): React.JSX.Element {
  const t = useTranslations('events.results');
  const router = useRouter();
  const { result, pending, formProps } = useKeptForm(enterGameResult, { resetOnSuccess: true });
  const err = (path: string): string | undefined => errorFor(result, path);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  return (
    <form {...formProps} aria-label={t('enterLabel')} className="flex flex-col gap-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <EventFormError result={result} />
      <div className="grid gap-3 sm:grid-cols-5">
        <Input
          label={t('roundLabel')}
          name="round"
          type="number"
          min={1}
          max={50}
          defaultValue={String(round)}
          error={err('round')}
        />
        <Input
          label={t('sideA')}
          name="sideA"
          maxLength={60}
          required
          error={err('sides.0.label')}
        />
        <Input
          label={t('scoreA')}
          name="scoreA"
          type="number"
          min={0}
          required
          error={err('score.0')}
        />
        <Input
          label={t('sideB')}
          name="sideB"
          maxLength={60}
          required
          error={err('sides.1.label')}
        />
        <Input
          label={t('scoreB')}
          name="scoreB"
          type="number"
          min={0}
          required
          error={err('score.1')}
        />
      </div>
      {competitive && players.length > 1 ? (
        <div className="grid gap-3 sm:grid-cols-2" data-testid="result-players">
          {(['sideAUser', 'sideBUser'] as const).map((name, index) => (
            <fieldset key={name} className="flex flex-col gap-1">
              <legend className="type-caption text-foreground-muted">
                {t('playersOf', { side: index === 0 ? t('sideA') : t('sideB') })}
              </legend>
              {players.map((player) => (
                <PlayerBox key={player.userId} name={name} player={player} host={t('host')} />
              ))}
            </fieldset>
          ))}
        </div>
      ) : null}
      <Button
        type="submit"
        size="sm"
        loading={pending}
        className="self-start"
        iconRight={<Icon name="check" />}
      >
        {t('enter')}
      </Button>
    </form>
  );
}

function ConfirmButton({
  csrf,
  eventId,
  resultId,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly resultId: string;
}): React.JSX.Element {
  const t = useTranslations('events.results');
  const router = useRouter();
  const { result, pending, formProps } = useKeptForm(confirmGameResult);
  useEffect(() => {
    if (result?.ok === true) router.refresh();
  }, [result, router]);
  return (
    <form {...formProps} className="inline-flex items-center gap-2">
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="resultId" value={resultId} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        {t('confirm')}
      </Button>
      {result?.ok === false ? (
        <span role="alert" className="type-caption text-danger">
          {result.message}
        </span>
      ) : null}
    </form>
  );
}

function PlayerBox({
  name,
  player,
  host,
}: {
  readonly name: string;
  readonly player: GameResultList['players'][number];
  readonly host: string;
}): React.JSX.Element {
  const id = useId();
  return (
    <div className="flex items-center gap-2 text-sm">
      <input
        id={id}
        type="checkbox"
        name={name}
        value={player.userId}
        className="size-4 accent-brand"
      />
      <label htmlFor={id}>{player.name ?? host}</label>
    </div>
  );
}
