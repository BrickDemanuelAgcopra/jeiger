'use client';

/**
 * The venue's quote on an outing or party request — TASK-243e (`RST-4`,
 * `RST-6`, `RST-7`; ADR-181 §4).
 *
 * What the venue sent, line by line (a function room with its own time beside
 * the lanes or the course), the deposit and when the balance and the final
 * headcount are due, what a cancellation gives back, and how long it stands.
 * Accept accepts the booking and the deposit then falls due below; Decline
 * leaves the request open for another quote. Only a quote still standing
 * offers either.
 *
 * TASK-243l: a shotgun quote also says the round and the groups on each
 * starting hole; every group tees off at the event's start.
 */

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Button, formatMoney } from '@jeiger/ui';
import type { VenueQuote } from '@jeiger/contracts';

import { answerVenueQuote } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { useKeptForm } from '@/components/forms/kept-form';

export interface VenueQuoteCardProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly quote: VenueQuote;
  /** The event's zone, for the dates and a line's own time. */
  readonly timezone: string;
  /** TASK-243l: the event's start, when every shotgun group tees off. */
  readonly startsAt?: string | null;
  readonly locked: boolean;
}

export function VenueQuoteCard(props: VenueQuoteCardProps): React.JSX.Element {
  const { csrf, eventId, quote, timezone, locked, startsAt } = props;
  const t = useTranslations('events.venueQuote');
  const locale = useLocale();
  const router = useRouter();
  const answer = useKeptForm(answerVenueQuote);

  useEffect(() => {
    if (answer.result?.ok === true) router.refresh();
  }, [answer.result, router]);

  const money = (minor: number): string => formatMoney(minor, quote.currency, locale);
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      timeZone: timezone,
    }).format(new Date(iso));
  const clock = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: timezone,
    }).format(new Date(iso));
  const standing = quote.status === 'sent' && !quote.expired;
  const state = quote.expired ? 'expired' : quote.status;

  return (
    <section
      aria-labelledby={`${eventId}-venue-quote`}
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-quote"
    >
      <h3 id={`${eventId}-venue-quote`} className="type-label">
        {t('heading')}
      </h3>
      <p className="text-sm" data-testid="venue-quote-status">
        {t(`status.${state}`, { total: money(quote.totalMinor) })}
      </p>
      <ul className="flex flex-col gap-1 text-sm" data-testid="venue-quote-lines">
        {quote.lines.map((line, index) => (
          <li key={`${line.label}-${String(index)}`}>
            {line.startsAt === null || line.endsAt === null
              ? t('line', {
                  quantity: line.quantity,
                  label: line.label,
                  price: money(line.unitPriceMinor),
                  amount: money(line.quantity * line.unitPriceMinor),
                })
              : t('lineTimed', {
                  quantity: line.quantity,
                  label: line.label,
                  price: money(line.unitPriceMinor),
                  amount: money(line.quantity * line.unitPriceMinor),
                  day: day(line.startsAt),
                  from: clock(line.startsAt),
                  to: clock(line.endsAt),
                })}
          </li>
        ))}
      </ul>
      {quote.shotgun == null ? null : (
        <div className="flex flex-col gap-1 text-sm" data-testid="venue-quote-shotgun">
          <p>
            {t('shotgun', {
              holes: quote.shotgun.holes,
              time: startsAt == null ? '' : clock(startsAt),
            })}
          </p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-foreground-muted">
            {quote.shotgun.starts.map((start) => (
              <li key={start.hole}>
                {t('shotgunStart', { hole: start.hole, groups: start.groups })}
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="text-sm">
        {quote.depositMinor > 0
          ? t('deposit', { deposit: money(quote.depositMinor) })
          : t('whole', { total: money(quote.totalMinor) })}
      </p>
      <ul className="flex flex-col gap-1 text-sm text-foreground-muted">
        {quote.depositDueAt === null ? null : (
          <li>{t('depositDue', { date: day(quote.depositDueAt) })}</li>
        )}
        {quote.balanceDueAt === null ? null : (
          <li>{t('balanceDue', { date: day(quote.balanceDueAt) })}</li>
        )}
        {quote.finalHeadcountAt === null ? null : (
          <li>{t('headcountDue', { date: day(quote.finalHeadcountAt) })}</li>
        )}
        {quote.cancellation.length === 0 ? (
          <li>{t('cancelAll')}</li>
        ) : (
          quote.cancellation
            .toSorted((a, b) => b.daysBefore - a.daysBefore)
            .map((step) => (
              <li key={step.daysBefore}>
                {t('cancelStep', { days: step.daysBefore, percent: step.refundPercent })}
              </li>
            ))
        )}
        {quote.note === null ? null : <li>{quote.note}</li>}
      </ul>
      {standing ? (
        <form
          action={answer.formProps.action}
          onSubmit={answer.formProps.onSubmit}
          className="flex flex-col gap-2"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <p className="text-xs text-foreground-muted">
            {t('expires', { date: day(quote.expiresAt) })}
          </p>
          <EventFormError result={answer.result} />
          {locked ? null : (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" name="answer" value="accept" loading={answer.pending}>
                {t('accept')}
              </Button>
              <Button type="submit" name="answer" value="decline" variant="ghost">
                {t('decline')}
              </Button>
            </div>
          )}
        </form>
      ) : null}
    </section>
  );
}
