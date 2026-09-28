/**
 * Self check-in kiosks (P81b · `RST-1`; feature map §22 row 4).
 *
 * A kiosk is a **device, not a person**: it has no account and no session, and
 * its whole authentication is a token on `x-jeiger-kiosk-token`. So this page
 * sets one up, shows its token exactly once, and signs it out — and the kiosk
 * screen itself is `/kiosk` on this same origin, where somebody types that
 * token into the tablet.
 *
 * P81a ships the kiosk's *basics*: the session, joining the waitlist, and
 * check-in by confirmation code. The full front-of-house kiosk is `RST-2`'s,
 * at P97.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { CreateKioskForm, KioskRow, type KiosksCopy } from '@/components/reservations/kiosks-panel';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { KIOSK_PATH } from '@/lib/routes';
import { can } from '@/lib/membership';
import { businessDetail } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import { kiosks as readKiosks } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.kiosks') };
}

export default async function KiosksPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, format] = await Promise.all([
    params,
    getTranslations('reservations'),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const [list, detail] = await Promise.all([readKiosks(businessId), businessDetail(businessId)]);
  const zone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';

  const copy: KiosksCopy = {
    name: t('kiosks.name'),
    locale: t('kiosks.locale'),
    localeHint: t('kiosks.localeHint'),
    languages: t('kiosks.languages'),
    languagesHint: t('kiosks.languagesHint'),
    create: t('kiosks.create'),
    token: t('kiosks.token'),
    tokenOnce: t('kiosks.tokenOnce'),
    revoke: t('kiosks.revoke'),
    revoked: t('kiosks.revoked'),
    active: t('kiosks.active'),
    inactive: t('kiosks.inactive'),
    lastSeen: t('kiosks.lastSeen'),
    neverSeen: t('kiosks.neverSeen'),
    kioskUrl: t('kiosks.kioskUrl'),
    kioskUrlHint: t('kiosks.kioskUrlHint', { path: KIOSK_PATH }),
  };

  return (
    <>
      <PageHeader title={t('tabs.kiosks')} description={t('kiosks.subtitle')} />
      <ReservationTabs businessId={businessId} active="kiosks" />

      <Panel title={t('kiosks.create')} description={t('kiosks.createHint')}>
        <CreateKioskForm businessId={businessId} csrfField={<CsrfField />} copy={copy} />
      </Panel>

      <Panel title={t('kiosks.title')} description={t('kiosks.hint')}>
        {!list.ok ? (
          <ReadNotice reason={list.reason} />
        ) : list.data.length === 0 ? (
          <EmptyNotice>{t('kiosks.empty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {list.data.map((kiosk) => (
              <li key={kiosk.id}>
                <KioskRow
                  businessId={businessId}
                  kiosk={kiosk}
                  csrfField={<CsrfField />}
                  copy={copy}
                  lastSeenLabel={
                    kiosk.lastSeenAt === null
                      ? copy.neverSeen
                      : format.dateTime(new Date(kiosk.lastSeenAt), {
                          timeZone: zone,
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        })
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
