/**
 * `/events/:eventId/money` — the organizer's Money view of a cost share (P77 ·
 * TASK-077b · `CS-8`; feature map §28 "Organizer Money page: pending,
 * paid/unpaid, refunds, payouts"; ADR-085).
 *
 * Every party's line by the name on the apportionment table — never a contact —
 * with whether they paid, what was collected, and whether the venue has been
 * paid. A participant opening it sees their own line only; anybody else gets a
 * 404 (the API decides). Signed-in only: `/events/:id` is public, this
 * sub-path is not (`PUBLIC_PATTERNS` matches the event page alone).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema } from '@jeiger/contracts';

import { eventSettlement } from '@/lib/server/settlements';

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
  const settlement = await eventSettlement(eventId);
  if (settlement === null) notFound();

  const money = (minor: number): string => formatMoney(minor, settlement.currency, locale);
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
          {settlement.eventTitle ?? ts('untitled')}
        </Link>
      </p>

      <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm" data-testid="event-money">
        <dt>{t('status')}</dt>
        <dd>
          <Badge>{ts(`settlementStatus.${settlement.status}`)}</Badge>
        </dd>
        <dt>{t('agreed')}</dt>
        <dd>{money(settlement.totalAmount)}</dd>
        <dt>{t('collected')}</dt>
        <dd>{money(settlement.collectedAmount)}</dd>
        <dt>{t('charged')}</dt>
        <dd>{t(`policy.${settlement.chargePolicy}`, { date: date(settlement.chargeDueAt) })}</dd>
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

      <section aria-labelledby="money-lines" className="flex flex-col gap-2">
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
    </div>
  );
}
