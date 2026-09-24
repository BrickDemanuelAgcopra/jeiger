/**
 * RSVPs & Attendance ▸ No-shows (`RSVP-3`, feature map §14 row 4, §40; P86c).
 *
 * **Only rows somebody explicitly marked.** Nothing on this platform turns an
 * unscanned attendee into a no-show (PRD §12 q643): "nobody ran a scanner" and
 * "they did not turn up" are different facts, only one of them is about the
 * attendee, and a console that showed every unscanned attendee here would
 * libel an event nobody scanned at. So an empty page means nobody has been
 * marked — never that everybody arrived.
 */

import type { Metadata } from 'next';

import { AttendanceScreen, ATTENDANCE_SCREENS } from '@/components/community/attendance-screen';

export const metadata: Metadata = { title: 'No-shows' };

export default async function NoShowsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  return (
    <AttendanceScreen
      title="No-shows"
      description="People an organizer recorded as not having arrived. Only rows somebody decided: an unscanned attendee is “nobody has said”, which is the absence of a row here rather than a no-show, so an empty page means nobody was marked — not that everybody came."
      filter={ATTENDANCE_SCREENS['no-shows']}
      params={await searchParams}
      emptyUnfiltered="Nobody has been recorded as a no-show."
    />
  );
}
