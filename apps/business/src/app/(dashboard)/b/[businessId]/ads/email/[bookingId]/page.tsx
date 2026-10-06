/**
 * One email booking (P106q · `MON-3` over P106e's
 * `GET /businesses/:id/ads/email/bookings/:bookingId` and `…/cancel`;
 * ADR-166 §4).
 *
 * Where review got to (and the administrator's note — a rejection always has
 * one), the span, the sends against the most it may make, the clicks, the
 * price per thousand fixed when it was requested and what the sends so far
 * and all of them would cost, and the days it was sent on. Cancel is drawn
 * where `emailBookingCancellable` allows; it is never gated, and the sends
 * already made stay counted.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { AdsHeader } from '@/components/ads/ads-header';
import { CancelBookingForm } from '@/components/ads/placement-forms';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { adsCampaignPath } from '@/lib/ads-nav';
import { ADS_MARKETING } from '@/lib/ads-owner';
import {
  campaignNameOf,
  emailBookingCancellable,
  emailPlacementsPath,
  sendsProgress,
  slotNameOf,
} from '@/lib/ads-placements';
import { can } from '@/lib/membership';
import { campaigns as readCampaigns } from '@/lib/server/ads';
import { emailBookingReport, emailSlots } from '@/lib/server/ads-placements';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('tabs.email') };
}

export default async function EmailBookingPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; bookingId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, bookingId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, ADS_MARKETING)) return <PermissionRequired permission={ADS_MARKETING} />;

  const [t, locale, format, report, slots, campaigns] = await Promise.all([
    getTranslations('ads.email'),
    getLocale(),
    getFormatter(),
    emailBookingReport(businessId, bookingId),
    emailSlots(businessId),
    readCampaigns(businessId),
  ]);
  if (!report.ok && report.reason === 'not_found') notFound();

  const header = (
    <AdsHeader
      businessId={businessId}
      permissions={mine.permissions}
      active="email"
      done={query['done']}
    />
  );
  const back = (
    <p>
      <Link
        href={emailPlacementsPath(businessId) as Route}
        className="text-sm text-link underline underline-offset-2"
      >
        {t('back')}
      </Link>
    </p>
  );
  if (!report.ok) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        {back}
        <ReadNotice reason={report.reason} />
      </div>
    );
  }

  const { booking, days } = report.data;
  const campaignName = campaignNameOf(campaigns.ok ? campaigns.data : [], booking.campaignId);
  const slotName = slotNameOf(slots.ok ? slots.data : [], booking.slotId);
  const money = (minor: number): string => formatMoney(minor, booking.currency, locale);
  const when = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });

  return (
    <div className="flex flex-col gap-6">
      {header}
      {back}

      <Panel title={campaignName ?? t('campaignGone')} description={t('bookingTitle')}>
        <dl className="grid gap-3 text-sm sm:grid-cols-2" data-testid="email-booking-details">
          <div>
            <dt className="text-foreground-muted">{t('fields.status')}</dt>
            <dd>
              <Badge size="sm" data-testid="email-booking-status" data-status={booking.status}>
                {t(`statuses.${booking.status}`)}
              </Badge>
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('fields.campaign')}</dt>
            <dd>
              <Link
                href={adsCampaignPath(businessId, booking.campaignId) as Route}
                className="text-link underline underline-offset-2"
              >
                {campaignName ?? t('campaignGone')}
              </Link>
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('fields.slot')}</dt>
            <dd>{slotName ?? t('slotClosed')}</dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('fields.dates')}</dt>
            <dd className="tabular-nums">
              {t('dates', { from: booking.startsOn, to: booking.endsOn })}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('fields.sends')}</dt>
            <dd className="flex flex-col gap-1 tabular-nums" data-testid="email-booking-sends">
              {t('sends', { sends: booking.sends, maxSends: booking.maxSends })}
              <meter
                min={0}
                max={100}
                value={sendsProgress(booking)}
                aria-label={t('sendsMeter')}
                className="w-40"
              />
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('fields.clicks')}</dt>
            <dd className="tabular-nums">{format.number(booking.clicks)}</dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('fields.price')}</dt>
            <dd className="tabular-nums" data-testid="email-booking-price">
              {t('perThousand', { price: money(booking.pricePerThousandMinor) })}
            </dd>
          </div>
          <div>
            <dt className="text-foreground-muted">{t('fields.cost')}</dt>
            <dd className="tabular-nums" data-testid="email-booking-cost">
              {t('cost', {
                soFar: money(booking.chargeSoFarMinor),
                max: money(booking.maxChargeMinor),
              })}
            </dd>
          </div>
          {booking.decisionNote === null ? null : (
            <div className="sm:col-span-2">
              <dt className="text-foreground-muted">{t('fields.note')}</dt>
              <dd data-testid="email-booking-note">{booking.decisionNote}</dd>
            </div>
          )}
        </dl>
        <p className="mt-3 text-xs text-foreground-muted" data-testid="email-booking-dates">
          {t('requestedOn', { date: when(booking.createdAt) })}
          {booking.decidedAt === null
            ? null
            : ` · ${t('decidedOn', { date: when(booking.decidedAt) })}`}
          {booking.cancelledAt === null
            ? null
            : ` · ${t('cancelledOn', { date: when(booking.cancelledAt) })}`}
        </p>
        <p className="mt-3 text-xs text-foreground-muted">{t('how.notCharged')}</p>
      </Panel>

      <Panel title={t('cancel.title')}>
        {emailBookingCancellable(booking.status) ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-foreground-muted">{t('cancel.hint')}</p>
            <CancelBookingForm
              businessId={businessId}
              bookingId={booking.id}
              csrfField={<CsrfField />}
            />
          </div>
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="email-booking-settled">
            {t(`settled.${booking.status}`)}
          </p>
        )}
      </Panel>

      <Panel title={t('daysTitle')} description={t('daysHint')}>
        {days.length === 0 ? (
          <EmptyNotice>{t('noDays')}</EmptyNotice>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="email-booking-days">
              <caption className="sr-only">{t('daysTitle')}</caption>
              <thead className="text-foreground-muted">
                <tr>
                  <th scope="col" className="py-1 pr-3 font-normal">
                    {t('columns.day')}
                  </th>
                  <th scope="col" className="py-1 pr-3 text-right font-normal">
                    {t('columns.sends')}
                  </th>
                  <th scope="col" className="py-1 text-right font-normal">
                    {t('columns.clicks')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {days.map((day) => (
                  <tr key={day.day} className="border-t border-border">
                    <td className="py-1 pr-3 tabular-nums">{day.day}</td>
                    <td className="py-1 pr-3 text-right tabular-nums">
                      {format.number(day.sends)}
                    </td>
                    <td className="py-1 text-right tabular-nums">{format.number(day.clicks)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
