/**
 * `/donations` — _My donations_ (`RSVP-5`; TASK-103c; feature map §14 row 6,
 * Consumer column; ADR-151).
 *
 * Everything the account has given, newest first, from `GET /me/donations`:
 * the gift (the organizer's money), what was charged with the `donation_fee`
 * on top (q1035), what came back, and whether the gift was anonymous. Each row
 * names its event from the event's own read — what this viewer may see — and
 * links to it; an event the viewer can no longer see says so.
 *
 * Reached from the events hub and from a campaign's "Your gifts".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { eventHref } from '@/lib/event-form';
import { MY_DONATIONS_PATH } from '@/lib/giving-view';
import { eventView } from '@/lib/server/events';
import { isRefused, myDonations } from '@/lib/server/giving';
import { hasSessionCookie } from '@/lib/server/session';
import { glassPanel } from '@/lib/glass';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('giving.myDonations');
  return { title: t('title'), robots: { index: false, follow: false } };
}

export default async function MyDonationsPage(): Promise<React.JSX.Element> {
  if (!(await hasSessionCookie())) {
    redirect(`/login?next=${encodeURIComponent(MY_DONATIONS_PATH)}`);
  }

  const [t, tStatus, locale, donations] = await Promise.all([
    getTranslations('giving.myDonations'),
    getTranslations('giving.fundraising.donationStatus'),
    getLocale(),
    myDonations(),
  ]);
  const rows = donations === null || isRefused(donations) ? [] : donations;
  // One read per distinct event; `eventView` is `cache()`d per request.
  const events = new Map(
    await Promise.all(
      [...new Set(rows.map((row) => row.eventId))].map(
        async (id) => [id, await eventView(id)] as const,
      ),
    ),
  );
  const day = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(iso));

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <h1 className="type-h1">{t('title')}</h1>

      {donations !== null && isRefused(donations) ? (
        <p className="text-sm" data-testid="my-donations-refused">
          {donations.message}
        </p>
      ) : rows.length === 0 ? (
        <p
          className={glassPanel('text-sm text-foreground-muted p-4')}
          data-testid="my-donations-empty"
        >
          {t('empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((row) => {
            const event = events.get(row.eventId) ?? null;
            const money = (minor: number): string => formatMoney(minor, row.currency, locale);
            return (
              <li
                key={row.id}
                className={glassPanel('flex flex-col gap-1 p-4')}
                data-testid="my-donation-row"
              >
                <div className="flex flex-wrap items-center gap-2">
                  {event === null ? (
                    <p className="font-medium">{t('untitledEvent')}</p>
                  ) : (
                    <Link
                      href={eventHref(event.id)}
                      className="font-medium underline underline-offset-4"
                    >
                      {event.title ?? t('untitledEvent')}
                    </Link>
                  )}
                  <Badge size="sm">{tStatus(row.status)}</Badge>
                </div>
                <p className="text-sm tabular-nums">
                  {t('row', { amount: money(row.amountMinor), total: money(row.totalMinor) })}
                </p>
                {row.refundedMinor === 0 ? null : (
                  <p className="text-sm tabular-nums">
                    {t('refunded', { amount: money(row.refundedMinor) })}
                  </p>
                )}
                <p className="text-xs text-foreground-muted">
                  {day(row.paidAt ?? row.createdAt)}
                  {row.anonymous ? ` · ${t('anonymous')}` : ''}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
