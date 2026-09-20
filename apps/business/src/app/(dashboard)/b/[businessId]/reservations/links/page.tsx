/**
 * Booking links (P81b · `RST-1`; feature map §22 "booking links,
 * Google/Apple Maps/social booking").
 *
 * Feature map §22 names "partner APIs" alongside these, and no partner adapter
 * ships (PRD §12 q538): a booking link needs none. It is a
 * `reservation_links` row whose `source` records where it was posted, so a
 * restaurant can put one on its Google listing and one on Instagram and see
 * which brought the bookings — without anything tracking the person who
 * clicked.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CreateLinkForm, LinkRow, type LinksCopy } from '@/components/reservations/links-panel';
import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { bookingLinks } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.links') };
}

export default async function ReservationLinksPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t] = await Promise.all([params, getTranslations('reservations')]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const links = await bookingLinks(businessId);

  const copy: LinksCopy = {
    label: t('links.label'),
    labelHint: t('links.labelHint'),
    source: t('links.source'),
    /*
     * Spelled out rather than mapped over `BOOKING_LINK_SOURCES`, so that a
     * source added to the catalogue is a TypeScript error here — a missing
     * translation would otherwise render as the literal key on the page.
     */
    sources: {
      website: t('links.sources.website'),
      google: t('links.sources.google'),
      apple_maps: t('links.sources.apple_maps'),
      instagram: t('links.sources.instagram'),
      facebook: t('links.sources.facebook'),
      tiktok: t('links.sources.tiktok'),
      email: t('links.sources.email'),
      other: t('links.sources.other'),
    },
    create: t('links.create'),
    created: t('links.created'),
    url: t('links.url'),
    reservations: t('links.reservations'),
    turnOff: t('links.turnOff'),
    turnOn: t('links.turnOn'),
    changed: t('links.changed'),
    on: t('links.on'),
    off: t('links.off'),
  };

  return (
    <>
      <PageHeader title={t('tabs.links')} description={t('links.subtitle')} />
      <ReservationTabs businessId={businessId} active="links" />

      <Panel title={t('links.create')} description={t('links.createHint')}>
        <CreateLinkForm businessId={businessId} csrfField={<CsrfField />} copy={copy} />
      </Panel>

      <Panel title={t('links.title')} description={t('links.hint')}>
        {!links.ok ? (
          <ReadNotice reason={links.reason} />
        ) : links.data.length === 0 ? (
          <EmptyNotice>{t('links.empty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {links.data.map((link) => (
              <li key={link.id}>
                <LinkRow
                  businessId={businessId}
                  link={link}
                  csrfField={<CsrfField />}
                  copy={copy}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
