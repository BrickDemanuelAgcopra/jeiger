/**
 * `/events/:eventId/money` — the organizer's Money page (P77 · TASK-077b ·
 * `CS-8`; P86c · TASK-086c · `RSVP-4`; TASK-103d · `RSVP-5`; feature map §28
 * row 4; ADR-085, ADR-104, ADR-151).
 *
 * ## Three halves, three owners, and the page 404s only when it has none
 *
 * The **cost-share** half is P77's: every party's line by the name on the
 * apportionment table — never a contact — with whether they paid, what was
 * collected, and whether the venue has been paid. A participant opening it
 * sees their own line only.
 *
 * The **ticket** half is P86b's `GET …/tickets/sales`, and it is the
 * organizer's alone. Each half is read from the module that owns it and each
 * answers `null` for somebody it is not for, which is why this page renders
 * whichever it got: a paid Meetup has tickets and no cost share, a Date Event
 * has a cost share and no tickets, and either is a complete Money page. Before
 * P86c the page `notFound()`ed on a missing settlement, which would have
 * hidden every ticket figure on every event that sells one.
 *
 * The **donations** half is P103b's `GET …/fundraising/manage` (TASK-103d),
 * the organizer's (editors') alone too. A `fundraising` event whose campaign
 * nobody has started answers 404 there, exactly as a stranger would — so the
 * event view decides: an editor of a fundraising event with no campaign is
 * drawn the form that starts one, because that write has no other home
 * (P86c's rule: a form whose read is a 404 until the write happens must be the
 * write).
 *
 * Signed-in only: `/events/:id` is public, this sub-path is not
 * (`PUBLIC_PATTERNS` matches the event page alone).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { eventZone, IdSchema, isOrganizerEvent } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { FundraisingMoney } from '@/components/events/fundraising-money';
import { TicketMoney } from '@/components/events/ticket-money';
import { csrfToken } from '@/lib/server/csrf';
import { eventView } from '@/lib/server/events';
import { fundraisingSummary, isRefused as givingRefused } from '@/lib/server/giving';
import { eventSettlement } from '@/lib/server/settlements';
import { isRefused, ticketSales } from '@/lib/server/tickets';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('settlements.event');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function EventMoneyPage({
  params,
}: {
  readonly params: Promise<{ readonly eventId: string }>;
}): Promise<React.JSX.Element> {
  const [{ eventId }, t, ts, locale] = await Promise.all([
    params,
    getTranslations('settlements.event'),
    getTranslations('settlements'),
    getLocale(),
  ]);
  if (!IdSchema.safeParse(eventId).success) notFound();
  const [settlement, sales, csrf, event] = await Promise.all([
    eventSettlement(eventId),
    ticketSales(eventId),
    csrfToken(),
    eventView(eventId),
  ]);
  // Only an editor of a fundraising event has a donations half, started or not.
  const fundraising =
    event !== null && event.type === 'fundraising' && isOrganizerEvent(event) ? event : null;
  const summary = fundraising === null ? null : await fundraisingSummary(eventId);
  const donations = summary === null || givingRefused(summary) ? null : summary;
  // A refusal on one half is not a reason to hide another; only having none
  // means this page is not for this viewer.
  const ticketing = sales === null || isRefused(sales) ? null : sales;
  if (settlement === null && ticketing === null && fundraising === null) notFound();

  const money = (minor: number): string =>
    formatMoney(minor, settlement?.currency ?? ticketing?.currency ?? 'USD', locale);
  const date = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <h1 className="type-h1">{t('title')}</h1>
      <p className="type-body">
        <Link
          href={`/events/${eventId}` as Route}
          className="text-link underline-offset-2 hover:underline"
        >
          {settlement?.eventTitle ?? event?.title ?? ts('untitled')}
        </Link>
      </p>

      {ticketing === null ? null : <TicketMoney csrf={csrf} sales={ticketing} locale={locale} />}

      {fundraising === null || (summary !== null && givingRefused(summary)) ? null : (
        <FundraisingMoney
          csrf={csrf}
          eventId={eventId}
          summary={donations}
          zone={eventZone(fundraising.timezone)}
          locale={locale}
          defaultCurrency={fundraising.currency}
        />
      )}

      {settlement === null ? null : (
        <>
          <dl
            className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm"
            data-testid="event-money"
          >
            <dt>{t('status')}</dt>
            <dd>
              <Badge>{ts(`settlementStatus.${settlement.status}`)}</Badge>
            </dd>
            <dt>{t('agreed')}</dt>
            <dd>{money(settlement.totalAmount)}</dd>
            <dt>{t('collected')}</dt>
            <dd>{money(settlement.collectedAmount)}</dd>
            <dt>{t('charged')}</dt>
            <dd>
              {t(`policy.${settlement.chargePolicy}`, { date: date(settlement.chargeDueAt) })}
            </dd>
            {settlement.venueName === null ? null : (
              <>
                <dt>{t('venue')}</dt>
                <dd>
                  {t(`venuePaid.${settlement.payoutStatus}`, {
                    venue: settlement.venueName,
                    date: date(settlement.payoutDueAt),
                  })}
                </dd>
              </>
            )}
            {settlement.decidedByRps ? (
              <>
                <dt>{t('decided')}</dt>
                <dd>{ts('rps')}</dd>
              </>
            ) : null}
          </dl>

          <section aria-labelledby="money-lines" className={glassPanel({ className: 'gap-2' })}>
            <h2 id="money-lines" className="type-h3">
              {settlement.viewerIsOrganizer ? t('everyone') : t('yours')}
            </h2>
            <ul className="flex flex-col gap-2" data-testid="money-lines">
              {settlement.lines.map((line) => (
                <li
                  key={line.chargeId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-3"
                >
                  <span className="flex flex-col">
                    <span className="font-medium">
                      {line.party === 'organizer' ? t('you') : line.name}
                    </span>
                    <span className="type-body-sm text-foreground-muted">
                      {ts('shareLine', { pct: line.sharePct, amount: money(line.amount) })}
                      {line.refundedAmount > 0
                        ? ` · ${t('refunded', { amount: money(line.refundedAmount) })}`
                        : ''}
                    </span>
                  </span>
                  <Badge>{ts(`status.${line.status}`)}</Badge>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </div>
  );
}
