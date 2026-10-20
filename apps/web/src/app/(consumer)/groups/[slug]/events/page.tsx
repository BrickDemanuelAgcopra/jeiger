/**
 * `/groups/:slug/events` — the group's calendar (feature map §10 "group page
 * with events"; `GET /groups/:groupId/events`).
 *
 * Upcoming by default, past on `?when=past`. The list is a summary — title,
 * start, format, paid — because a per-viewer value such as the online link
 * never travels on a list (CLAUDE.md, P49). Each entry links to the event
 * page (P52), which asks the API again what this viewer may see.
 */

import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, EventCard } from '@jeiger/ui';
import type { GroupEventSummary, GroupEventWindow } from '@jeiger/contracts';

import { eventHref } from '@/lib/event-form';
import { groupTabHref } from '@/lib/group-view';
import { groupEvents, loadGroupPage } from '@/lib/server/groups';

export default async function GroupEventsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<{ when?: string | string[] }>;
}): Promise<React.JSX.Element> {
  const [{ slug }, query, t, tType, locale] = await Promise.all([
    params,
    searchParams,
    getTranslations('groups.events'),
    getTranslations('events.new.type'),
    getLocale(),
  ]);

  const page = await loadGroupPage(slug);
  if (page === null) notFound();

  const when: GroupEventWindow = query.when === 'past' ? 'past' : 'upcoming';
  const events = await groupEvents(page.group.id, when);
  const base = groupTabHref(page.group.slug, 'events');

  return (
    <section aria-labelledby="events-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="events-heading" className="type-h3">
          {t(when)}
        </h2>
        <nav aria-label={t('windowLabel')} className="flex gap-3 text-sm">
          <Link
            href={base}
            aria-current={when === 'upcoming' ? 'page' : undefined}
            className="underline-offset-4 hover:underline aria-[current=page]:font-semibold"
          >
            {t('upcoming')}
          </Link>
          <Link
            href={`${base}?when=past`}
            aria-current={when === 'past' ? 'page' : undefined}
            className="underline-offset-4 hover:underline aria-[current=page]:font-semibold"
          >
            {t('past')}
          </Link>
        </nav>
      </div>

      {events === null || events.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t(when === 'past' ? 'nonePast' : 'none')}</p>
      ) : (
        // The kit's event card (feature map §10 "group page with events", §11 "event
        // lists"), as on My events: the type as the eyebrow, and in the corner what
        // this summary carries (cancelled, format, paid) in this language.
        <ul className="grid gap-4 sm:grid-cols-2" data-testid="group-events">
          {events.items.map((event) => (
            <li key={event.id} className="flex">
              <EventCard
                className="w-full"
                headingLevel={3}
                href={eventHref(event.id)}
                event={{
                  id: event.id,
                  title: event.title ?? t('untitled'),
                  ...(event.type === 'meetup' || event.type === 'date' ? { kind: event.type } : {}),
                  when: startLabel(event, locale),
                }}
                kindLabel={tType(event.type)}
                badge={
                  <span className="flex flex-wrap justify-end gap-1.5">
                    {event.status === 'cancelled' ? (
                      <Badge size="sm" tone="danger">
                        {t('cancelled')}
                      </Badge>
                    ) : null}
                    <Badge size="sm" tone="neutral">
                      {t(`format.${event.format}`)}
                    </Badge>
                    {event.isPaid ? (
                      <Badge size="sm" tone="neutral">
                        {t('paid')}
                      </Badge>
                    ) : null}
                  </span>
                }
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** In the event's own zone, because a run starting at 08:00 in London starts at 08:00. */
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
