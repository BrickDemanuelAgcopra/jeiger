/**
 * The RSVPs & Attendance section landing (feature map §14, §40).
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'RSVPs & Attendance' };

export default async function RsvpsSectionPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/rsvps-attendance"
      description="Who said they were coming, and what the platform does about it. Four of this section’s five screens are features that do not exist yet — the waitlist, tickets, QR check-in and the no-show record are RSVP-2 to RSVP-4 — and each says which task builds it rather than showing an empty table."
    />
  );
}
