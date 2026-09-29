/**
 * The shifts seatings may start in (P81b · `RST-1`; feature map §22 "Shifts").
 *
 * P97d · `RST-2` "shifts (copy)": copy one under a new name. The copy starts
 * **inactive** so the host can change its hours before it offers a single start
 * (PRD §12 q874). It is offered only while the grid has a free row: the grid is
 * saved whole and a shift beyond its rows would be deleted by the next save.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import { ShiftsForm } from '@/components/reservations/shifts-form';
import { ShiftCopyForm } from '@/components/guest-manager/guest-manager-forms';
import { WEEKDAYS } from '@/lib/hours-form';
import { MAX_SHIFT_ROWS } from '@/lib/reservation-form';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { reservationShifts } from '@/lib/server/restaurant';

const MANAGE = 'permission.reservation.manage';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.shifts') };
}

export default async function ReservationShiftsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, tHours] = await Promise.all([
    params,
    getTranslations('reservations'),
    getTranslations('hours'),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const shifts = await reservationShifts(businessId);

  // The weekday names the Hours screen already ships, rather than a second
  // set: one catalogue of day names per app, translated once.
  const days = Object.fromEntries(WEEKDAYS.map((day) => [day, tHours(`days.${day}`)])) as Record<
    (typeof WEEKDAYS)[number],
    string
  >;

  return (
    <>
      <PageHeader title={t('tabs.shifts')} description={t('shifts.subtitle')} />
      <ReservationTabs businessId={businessId} active="shifts" />

      <Panel title={t('shifts.title')} description={t('shifts.hint')}>
        {shifts.ok ? (
          <ShiftsForm
            businessId={businessId}
            shifts={shifts.data}
            csrfField={<CsrfField />}
            copy={{
              name: t('shifts.name'),
              intervalMinutes: t('shifts.intervalMinutes'),
              intervalHint: t('shifts.intervalHint'),
              maxParty: t('shifts.maxParty'),
              maxPartyHint: t('shifts.maxPartyHint'),
              active: t('shifts.active'),
              opens: t('shifts.opens'),
              closes: t('shifts.closes'),
              days,
              shift: t('shifts.shift'),
              overnightHint: t('shifts.overnightHint'),
              save: t('shifts.save'),
              saved: t('shifts.saved'),
            }}
          />
        ) : (
          <ReadNotice reason={shifts.reason} />
        )}
      </Panel>

      {shifts.ok && shifts.data.length > 0 ? (
        <Panel title={t('shifts.copyTitle')} description={t('shifts.copyHint')}>
          {shifts.data.length < MAX_SHIFT_ROWS ? (
            <ShiftCopyForm businessId={businessId} shifts={shifts.data} csrfField={<CsrfField />} />
          ) : (
            <p className="text-sm text-foreground-muted">
              {t('shifts.copyFull', { max: MAX_SHIFT_ROWS })}
            </p>
          )}
        </Panel>
      ) : null}
    </>
  );
}
