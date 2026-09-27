/**
 * Restaurants (feature map §22, §40 ▸ Restaurants; P95 · TASK-095), over P81's
 * `/admin/restaurant/*`. Guest Manager and Tables/Floor Plans are TASK-097's,
 * Menus/Ordering TASK-098's.
 */

import type { Metadata } from 'next';

import { SectionPage } from '@/components/shell/section-page';

export const metadata: Metadata = { title: 'Restaurants' };

export default async function RestaurantsPage(): Promise<React.JSX.Element> {
  return (
    <SectionPage
      path="/restaurants"
      description="Reservations, walk-in waitlists, host kiosks and guest surveys across every restaurant, with the booking and waitlist rules. Read-only over the bookings: each belongs to its restaurant."
    />
  );
}
