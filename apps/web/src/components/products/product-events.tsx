/**
 * "Events with this product" on `/products/:id` (TASK-132b · `HOME-8`, `HOME-4`;
 * `GET /products/:id/events`).
 *
 * The published events that use the product as their Theme, as this viewer may
 * see them — the API decides which (`EventAccess`'s rule), this draws what it
 * answers. The kit's event card, as on a group's events page: the type as the
 * eyebrow, the start in the event's own zone, format and paid in the corner,
 * and the card links to the event page, which asks the API again.
 *
 * Upcoming first, the soonest first, then past, the most recent first (q1293,
 * the owner's ruling) — the API's order, drawn as answered. The page is a
 * keyset (`?eventsAfter=`, the API's cursor), so "More events" goes forward and
 * "From the start" goes back to the first page; there is no page number to show.
 */

import type { Route } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import type { GroupEventSummary, ProductEventPage } from '@jeiger/contracts';
import { Badge, EventCard } from '@jeiger/ui';

import { eventHref } from '@/lib/event-form';

/** The query parameter the keyset rides on. */
export const EVENTS_AFTER_PARAM = 'eventsAfter';

export async function ProductEvents({
  page,
  path,
  after,
  locale,
}: {
  readonly page: ProductEventPage;
  /** The product page's own path, the base of the paging links. */
  readonly path: string;
  /** The keyset this page was read from, when it is not the first. */
  readonly after: string | undefined;
  readonly locale: string;
}): Promise<React.JSX.Element> {
  const [t, tGroup, tType] = await Promise.all([
    getTranslations('products.events'),
    getTranslations('groups.events'),
    getTranslations('events.new.type'),
  ]);

  return (
    <section
      id="product-events"
      aria-labelledby="product-events-heading"
      className="flex flex-col gap-4"
    >
      <h2 id="product-events-heading" className="type-h3">
        {t('heading')}
      </h2>

      {page.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">
          {t(after === undefined ? 'none' : 'noMore')}
        </p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2" data-testid="product-events">
          {page.items.map((event) => (
            <li key={event.id} className="flex">
              <EventCard
                className="w-full"
                headingLevel={3}
                href={eventHref(event.id)}
                event={{
                  id: event.id,
                  title: event.title ?? tGroup('untitled'),
                  ...(event.type === 'meetup' || event.type === 'date' ? { kind: event.type } : {}),
                  when: startLabel(event, locale),
                }}
                kindLabel={tType(event.type)}
                badge={
                  <span className="flex flex-wrap justify-end gap-1.5">
                    <Badge size="sm" tone="neutral">
                      {tGroup(`format.${event.format}`)}
                    </Badge>
                    {event.isPaid ? (
                      <Badge size="sm" tone="neutral">
                        {tGroup('paid')}
                      </Badge>
                    ) : null}
                  </span>
                }
              />
            </li>
          ))}
        </ul>
      )}

      {page.nextAfter === null && after === undefined ? null : (
        <nav aria-label={t('pagesLabel')} className="flex gap-4 text-sm">
          {after === undefined ? null : (
            <Link href={`${path}#product-events` as Route} className="underline underline-offset-4">
              {t('first')}
            </Link>
          )}
          {page.nextAfter === null ? null : (
            <Link
              href={
                `${path}?${EVENTS_AFTER_PARAM}=${encodeURIComponent(page.nextAfter)}#product-events` as Route
              }
              data-slot="product-events-more"
              className="underline underline-offset-4"
            >
              {t('more')}
            </Link>
          )}
        </nav>
      )}
    </section>
  );
}

/** In the event's own zone — the group events page's rule. */
function startLabel(event: GroupEventSummary, locale: string): string {
  if (event.startsAt === null) return '';
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(event.timezone === null ? {} : { timeZone: event.timezone }),
    }).format(new Date(event.startsAt));
  } catch {
    return new Date(event.startsAt).toISOString();
  }
}
