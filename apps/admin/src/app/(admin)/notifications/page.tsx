/**
 * Notifications (feature map §40 ▸ Notifications).
 *
 * The catalogue in `packages/contracts` is the only place a template key exists; this console writes the copy. A key with no row is listed at its default rather than being invisible.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Notifications' };

export default async function NotificationsPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/notifications"
      description="Everything JEIGER says to anybody: the template editor with its versions and locales, the per-channel settings, the trigger catalogue and the inbox channel."
    />
  );
}
