/**
 * The strings `BookingActions` needs, resolved on the server.
 *
 * `BookingActions` is a Client Component — it holds the "propose a time" panel
 * open — and the two pages that draw it are Server Components. Rather than
 * making the client fetch a message catalogue of its own, the server resolves
 * the dozen labels and passes them down as one object.
 *
 * It lives in `lib/` rather than in the component file because both pages call
 * it, and next to no logic: one `getTranslations` call and a literal. If it
 * grew a branch, that branch would belong in the component.
 *
 * Not `server-only`: it is imported by Server Components only today, but it
 * reaches nothing server-exclusive — `getTranslations` from `next-intl/server`
 * is what makes it server-side, and marking the module would put a
 * `server-only` import in the graph of anything that later shared a label.
 */

import { getTranslations } from 'next-intl/server';

import type { BookingActionCopy } from '@/components/bookings/booking-actions';

export async function bookingActionCopy(): Promise<BookingActionCopy> {
  const t = await getTranslations('bookings.actions');
  return {
    accept: t('accept'),
    decline: t('decline'),
    proposeTime: t('proposeTime'),
    proposeOpen: t('proposeOpen'),
    proposeCancel: t('proposeCancel'),
    note: t('note'),
    noteHint: t('noteHint'),
    date: t('date'),
    time: t('time'),
    duration: t('duration'),
    accepted: t('accepted'),
    declined: t('declined'),
    proposed: t('proposed'),
    settled: t('settled'),
    units: {
      legend: String(t.raw('unitsLegend')),
      hint: t('unitsHint'),
      taken: t('unitsTaken'),
    },
  };
}
