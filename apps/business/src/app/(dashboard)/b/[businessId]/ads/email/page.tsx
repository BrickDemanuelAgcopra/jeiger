/**
 * Email placements (P106q · `MON-3` over P106e's
 * `/businesses/:id/ads/email/{slots,bookings}`; feature map §39 "Email &
 * newsletter advertising": advertisers "buy email placements"; ADR-166 §4).
 *
 * How a placement works, the booking form — the open slots and this
 * listing's campaigns that can still run (`bookableCampaigns`), or a sentence
 * saying why there is none (`emailFormWaitOf`) — and the bookings, newest
 * first, each linking to its own page where it is reported and cancelled.
 *
 * Every route asks `permission.marketing.manage`; requesting also asks
 * `can('ads.campaigns')` and the `email_ads` switch where the campaign runs,
 * which no read answers beforehand — a refusal is worded on the form
 * (`email_ads_unavailable`, PRD §12 q1144). The price per thousand sends is
 * fixed when the booking is requested and shown on it then (q1144).
 *
 * Today's UTC date — the earliest a booking may start — is read after the
 * request's params, so the page stays dynamic (P89c).
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { gateOutcome } from '@jeiger/contracts';
import { Badge, formatMoney } from '@jeiger/ui';

import { AdsHeader, AdsStartNotice } from '@/components/ads/ads-header';
import { EmailBookingForm } from '@/components/ads/placement-forms';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ADS_MARKETING } from '@/lib/ads-owner';
import {
  bookableCampaigns,
  campaignNameOf,
  emailBookingPath,
  emailFormWaitOf,
  slotNameOf,
} from '@/lib/ads-placements';
import { can } from '@/lib/membership';
import { campaigns as readCampaigns } from '@/lib/server/ads';
import { emailBookings, emailSlots } from '@/lib/server/ads-placements';
import { canAt } from '@/lib/server/can';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('ads');
  return { title: t('tabs.email') };
}

export default async function EmailPlacementsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, ADS_MARKETING)) return <PermissionRequired permission={ADS_MARKETING} />;

  const [t, tAds, locale, decision, slots, bookings, campaigns] = await Promise.all([
    getTranslations('ads.email'),
    getTranslations('ads'),
    getLocale(),
    canAt(businessId, 'ads.campaigns'),
    emailSlots(businessId),
    emailBookings(businessId),
    readCampaigns(businessId),
  ]);
  const gate = gateOutcome(decision);
  const today = new Date().toISOString().slice(0, 10);
  const slotList = slots.ok ? slots.data : [];
  const campaignList = campaigns.ok ? campaigns.data : [];
  const wait = emailFormWaitOf(slotList, campaignList, gate);

  return (
    <div className="flex flex-col gap-6">
      <AdsHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="email"
        done={query['done']}
      />

      <Panel title={t('howTitle')}>
        <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="email-how">
          <li>{t('how.where')}</li>
          <li>{t('how.who')}</li>
          <li>{t('how.price')}</li>
          <li>{t('how.review')}</li>
          <li>{t('how.notCharged')}</li>
        </ul>
      </Panel>

      <Panel title={t('bookTitle')} description={t('bookHint')}>
        {!slots.ok ? (
          <ReadNotice reason={slots.reason} />
        ) : !campaigns.ok ? (
          <ReadNotice reason={campaigns.reason} />
        ) : wait === 'gated' ? (
          <AdsStartNotice businessId={businessId} outcome={gate} />
        ) : wait !== undefined ? (
          <p className="text-sm text-foreground-muted" data-testid={`email-wait-${wait}`}>
            {t(`waits.${wait}`)}
          </p>
        ) : (
          <EmailBookingForm
            businessId={businessId}
            slots={slotList.map((slot) => ({
              value: slot.id,
              label: t('slotOption', {
                name: slot.name,
                position: t(`positions.${slot.position}`),
              }),
            }))}
            campaigns={bookableCampaigns(campaignList).map((campaign) => ({
              value: campaign.id,
              label: `${campaign.name} · ${tAds(`statuses.${campaign.status}`)}`,
            }))}
            today={today}
            csrfField={<CsrfField />}
          />
        )}
      </Panel>

      <Panel title={t('bookingsTitle')}>
        {!bookings.ok ? (
          <ReadNotice reason={bookings.reason} />
        ) : bookings.data.length === 0 ? (
          <EmptyNotice>{t('noBookings')}</EmptyNotice>
        ) : (
          <ul className="flex flex-col gap-3" data-testid="email-bookings">
            {bookings.data.map((booking) => {
              const campaignName = campaignNameOf(campaignList, booking.campaignId);
              const slotName = slotNameOf(slotList, booking.slotId);
              return (
                <li
                  key={booking.id}
                  className="flex flex-col gap-1 rounded-md border border-border p-3 text-sm"
                  data-testid={`email-booking-${booking.id}`}
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href={emailBookingPath(businessId, booking.id) as Route}
                      className="text-link underline underline-offset-2"
                    >
                      {campaignName ?? t('campaignGone')}
                    </Link>
                    <Badge size="sm" data-status={booking.status}>
                      {t(`statuses.${booking.status}`)}
                    </Badge>
                  </div>
                  <p className="text-foreground-muted">
                    {t('bookingLine', {
                      slot: slotName ?? t('slotClosed'),
                      from: booking.startsOn,
                      to: booking.endsOn,
                    })}
                  </p>
                  <p className="tabular-nums">
                    {t('sendsLine', {
                      sends: booking.sends,
                      maxSends: booking.maxSends,
                      clicks: booking.clicks,
                      price: formatMoney(booking.pricePerThousandMinor, booking.currency, locale),
                    })}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>
    </div>
  );
}
