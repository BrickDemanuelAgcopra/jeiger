/**
 * The seating areas and their covers (P81b · `RST-1`; feature map §22 "seating
 * areas", "inventory", "capacity").
 *
 * This is the page a restaurant that cannot take a booking usually needs:
 * since P81a's self-review, opening without an active area is refused at the
 * settings write — a room with no covers had been "accepting" and answering
 * `full` to every slot, which told guests the restaurant was booked out when
 * it had simply never been set up.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { AreasForm } from '@/components/reservations/areas-form';
import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { reservationAreas } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.areas') };
}

export default async function ReservationAreasPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t] = await Promise.all([params, getTranslations('reservations')]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const areas = await reservationAreas(businessId);

  return (
    <>
      <PageHeader title={t('tabs.areas')} description={t('areas.subtitle')} />
      <ReservationTabs businessId={businessId} active="areas" />

      <Panel title={t('areas.title')} description={t('areas.hint')}>
        {areas.ok ? (
          <AreasForm
            businessId={businessId}
            areas={areas.data}
            csrfField={<CsrfField />}
            copy={{
              name: t('areas.name'),
              covers: t('areas.covers'),
              coversHint: t('areas.coversHint'),
              minParty: t('areas.minParty'),
              maxParty: t('areas.maxParty'),
              maxPartyHint: t('areas.maxPartyHint'),
              active: t('areas.active'),
              area: t('areas.area'),
              retiredHint: t('areas.retiredHint'),
              save: t('areas.save'),
              saved: t('areas.saved'),
            }}
          />
        ) : (
          <ReadNotice reason={areas.reason} />
        )}
      </Panel>
    </>
  );
}
