/**
 * RSVPs & Attendance ▸ QR Check-ins (`RSVP-3`, feature map §14 row 4, §40; P86c).
 *
 * Everybody an organizer let in, by scan or by hand. Its sibling *No-shows* is
 * the same list with the other status; both read `ATTENDANCE_SCREENS`.
 */

import type { Metadata } from 'next';

import { AttendanceScreen, ATTENDANCE_SCREENS } from '@/components/community/attendance-screen';

export const metadata: Metadata = { title: 'QR check-ins' };

export default async function QrCheckInsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <AttendanceScreen
      title="QR check-ins"
      description="People an organizer checked in — by scanning the attendee’s rotating code, by marking one row, or in bulk. The scanner works from an hour before an event to a day after it ends; both offsets are config rows."
      filter={ATTENDANCE_SCREENS['qr-check-ins']}
      params={await searchParams}
      emptyUnfiltered="Nobody has been checked in yet."
    />
  );
}
