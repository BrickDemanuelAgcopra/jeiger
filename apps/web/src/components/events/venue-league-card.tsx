'use client';

/**
 * League billing on the event page — TASK-243m (`RST-6`, `RST-7`; ADR-181 §5).
 *
 * For an occurrence of a weekly, counted series at a venue: either the offer
 * (start a league — every week booked, each charged on the saved card before it
 * starts — or the reason it cannot be one), or the league itself, week by week:
 * what each week is (scheduled, paid, being retried, unpaid, cancelled, not
 * booked), its amount and when its charge falls. A week nobody turns up for is
 * still charged; cancelling stops later charges, and a week already paid is
 * refunded only before the venue's cancellation cut-off (owner, 2026-11-25).
 * The card words both rules before the press.
 */

import { useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button, formatMoney } from '@jeiger/ui';
import type { VenueLeagueView } from '@jeiger/contracts';

import { changeVenueLeague } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { useKeptForm } from '@/components/forms/kept-form';
import type { ActionResult } from '@/actions/action-result';

export interface VenueLeagueCardProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly view: VenueLeagueView;
  /** The event's zone, for the dates. */
  readonly timezone: string;
  readonly locked: boolean;
}

export function VenueLeagueCard(props: VenueLeagueCardProps): React.JSX.Element | null {
  const { csrf, eventId, view, timezone, locked } = props;
  const t = useTranslations('events.venueLeague');
  const locale = useLocale();
  const router = useRouter();
  const key = useRef<{ move: string; key: string } | null>(null);
  const change = useKeptForm(async (previous: ActionResult<null> | undefined, form: FormData) => {
    // One key per move, reused if the same move is pressed again after a failure.
    const move = String(form.get('move') ?? '');
    if (key.current?.move !== move) key.current = { move, key: crypto.randomUUID() };
    form.set('idempotencyKey', key.current.key);
    return changeVenueLeague(previous, form);
  });

  useEffect(() => {
    if (change.result?.ok === true) {
      key.current = null;
      router.refresh();
    }
  }, [change.result, router]);

  const { league, offer } = view;
  if (league === null && offer === null) return null;

  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const money = (minor: number | null): string =>
    minor === null || league?.currency == null ? '—' : formatMoney(minor, league.currency, locale);
  const running = league?.status === 'active';

  return (
    <section
      aria-labelledby={`${eventId}-venue-league`}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-league"
    >
      <h3 id={`${eventId}-venue-league`} className="type-label">
        {t('heading')}
      </h3>

      {league === null ? null : (
        <>
          <p className="text-sm" data-testid="venue-league-status">
            {t(`status.${league.status}`, {
              weeks: league.weeks,
              paid: money(league.paidMinor),
              total: money(league.totalMinor),
            })}
          </p>
          <ol className="flex flex-col gap-1 text-sm" data-testid="venue-league-weeks">
            {league.schedule.map((week) => (
              <li key={week.week} data-state={week.state}>
                <span className="font-medium">{t('week', { week: week.week })}</span>{' '}
                {day(week.startsAt)} · {t(`state.${week.state}`)}
                {week.amountMinor === null ? null : <> · {money(week.amountMinor)}</>}
                <span className="block text-xs text-foreground-muted">
                  {week.state === 'scheduled'
                    ? t('chargeAt', { date: day(week.chargeAt) })
                    : week.state === 'retrying' && week.nextAttemptAt !== null
                      ? t('retryAt', { date: day(week.nextAttemptAt) })
                      : week.state === 'unpaid'
                        ? t('unpaidHint', { attempts: week.attempts })
                        : week.state === 'unbooked' && week.bookingRefusal !== null
                          ? t('unbookedHint')
                          : null}
                </span>
              </li>
            ))}
          </ol>
          {league.schedule.length < league.weeks ? (
            <p className="text-xs text-foreground-muted">
              {t('laterWeeks', { count: league.weeks - league.schedule.length })}
            </p>
          ) : null}
        </>
      )}

      {running ? (
        <form
          action={change.formProps.action}
          onSubmit={change.formProps.onSubmit}
          className="flex flex-col gap-2"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <input type="hidden" name="move" value="cancel" />
          <p className="text-xs text-foreground-muted">{t('cancelRule')}</p>
          <EventFormError result={change.result} />
          {locked ? null : (
            <div>
              <Button type="submit" variant="ghost" loading={change.pending}>
                {t('cancel')}
              </Button>
            </div>
          )}
        </form>
      ) : null}

      {offer === null ? null : offer.refusal !== null ? (
        <p className="text-sm text-foreground-muted" data-testid="venue-league-refusal">
          {t(`refusal.${offer.refusal}`)}
        </p>
      ) : (
        <form
          action={change.formProps.action}
          onSubmit={change.formProps.onSubmit}
          className="flex flex-col gap-2"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <input type="hidden" name="move" value="start" />
          <p className="text-sm">{t('offer', { weeks: offer.weeks ?? 0 })}</p>
          <ul className="flex flex-col gap-1 text-xs text-foreground-muted">
            <li>{t('ruleCharged')}</li>
            <li>{t('ruleMissed')}</li>
            <li>{t('ruleFailed')}</li>
            <li>{t('cancelRule')}</li>
          </ul>
          <EventFormError result={change.result} />
          {locked ? null : (
            <div>
              <Button type="submit" loading={change.pending}>
                {t('start', { weeks: offer.weeks ?? 0 })}
              </Button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
