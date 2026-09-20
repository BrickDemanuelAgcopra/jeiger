/**
 * A booking link (`RST-1`, feature map §22 "booking links, Google/Apple
 * Maps/social booking"; P81b · TASK-081b).
 *
 * A restaurant posts `/book/ABC123XYZ9` on its website or its map listing, and
 * this resolves the code to the restaurant and sends the guest straight into
 * its Reserve page — carrying the code, so the booking that results is
 * attributed to the link it came from.
 *
 * ## The code is public by design, and its answer is thin
 *
 * `BookingLinkTarget` is a business id, a name, a label and the code. A dead
 * or switched-off link is the same 404 as one that never existed, which is
 * what keeps a ten-character code from being an oracle for which restaurants
 * are on JEIGER.
 *
 * ## Why it redirects rather than rendering
 *
 * There is nothing here a guest wants to look at — they clicked "Book a table"
 * on somebody's Instagram. The Reserve page is the destination; this is the
 * indirection that lets a restaurant post one short URL and change nothing
 * when its listing's slug changes.
 */

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { reserveStepPath } from '@/lib/reservation-view';
import { business } from '@/lib/server/business';
import { bookingLinkTarget, isRefused } from '@/lib/server/restaurant';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('link.title'), robots: { index: false, follow: false } };
}

export default async function BookingLinkPage({
  params,
}: {
  readonly params: Promise<{ code: string }>;
}): Promise<React.JSX.Element> {
  const [{ code }, t] = await Promise.all([params, getTranslations('reservations')]);

  const target = await bookingLinkTarget(code);
  const listing = target === null || isRefused(target) ? null : await business(target.businessId);

  if (target === null || isRefused(target) || listing === null) {
    // A sentence rather than the site's 404: somebody followed a link a
    // restaurant published, and "that link no longer works, here is the
    // restaurant's name" is more use than a blank wall.
    return (
      <section className="space-y-2" data-testid="booking-link-dead">
        <h1 className="type-h2">{t('link.title')}</h1>
        <p className="text-sm">{t('link.dead')}</p>
      </section>
    );
  }

  // The slug rather than the id, so the Reserve page's listing layout resolves
  // the same way it does from anywhere else on the site.
  redirect(reserveStepPath(listing.slug, { linkCode: target.code }));
}
