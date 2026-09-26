import 'server-only';

/**
 * What a listing can promote, as `<select>` options (P93a).
 *
 * The three kinds `AdSubjectsService.assertOwned` accepts from a business —
 * its own listing, its products, and events **held at its venue** — each read
 * from the owner's route rather than guessed:
 *
 * - products from `GET /businesses/:id/products?status=active` (a draft or
 *   archived product is not live, and the service would stop serving it);
 * - events from the venue bookings the business has **accepted**, since that
 *   is what makes an event "held at this venue" to `EVENT_BOOKINGS`.
 *
 * A read that fails leaves its kind out rather than failing the page: the
 * other kinds are still promotable, and the service is what refuses anyway.
 */

import { getTranslations } from 'next-intl/server';

import type { SubjectOption } from '@/components/ads/campaign-form';
import { subjectValue } from '@/lib/ads-form';
import { products } from '@/lib/server/products';
import { venueBookings } from '@/lib/server/venue-bookings';

export async function adSubjectOptions(
  businessId: string,
  listingName: string,
): Promise<readonly SubjectOption[]> {
  const [t, items, bookings] = await Promise.all([
    getTranslations('ads.form'),
    products(businessId, { status: 'active', limit: 100 }),
    venueBookings(businessId, { status: 'accepted', limit: 100 }),
  ]);

  const options: SubjectOption[] = [
    {
      value: subjectValue({ type: 'business', id: businessId }),
      label: t('listing', { name: listingName }),
      type: 'business',
    },
  ];
  if (items.ok) {
    for (const item of items.data.items) {
      options.push({
        value: subjectValue({ type: 'product', id: item.id }),
        label: t('product', { name: item.name }),
        type: 'product',
      });
    }
  }
  if (bookings.ok) {
    const seen = new Set<string>();
    for (const booking of bookings.data.items) {
      if (seen.has(booking.eventId)) continue;
      seen.add(booking.eventId);
      options.push({
        value: subjectValue({ type: 'event', id: booking.eventId }),
        label: t('event', { name: booking.eventTitle ?? t('untitledEvent') }),
        type: 'event',
      });
    }
  }
  return options;
}
