/**
 * Restaurants (feature map §22, §40 ▸ Restaurants; P95 · TASK-095), over P81's
 * `/admin/restaurant/*`. Guest Manager and Tables/Floor Plans (P97d) explain the
 * add-on's grant and edit its rows; Menus/Ordering (P98c) explains Menu Vision,
 * the ordering registry and the commission and edits their rows.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Restaurants' };

export default async function RestaurantsPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/restaurants"
      description="Reservations, walk-in waitlists, host kiosks and guest surveys across every restaurant, with the booking, waitlist, Guest Manager, menu and ordering rules. Read-only over the bookings: each belongs to its restaurant."
    />
  );
}
