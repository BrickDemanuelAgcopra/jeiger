/**
 * `/events` — My events (P52 · `EVT-9`, feature map §11 "personal calendar
 * (attending/hosting/saved/past)").
 *
 * Four lists, each a URL (`?list=`), each `GET /me/events?list=`. A list the
 * API has not filled yet says so (`pending`) rather than rendering as empty,
 * which would read as "you have nothing".
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, chipVariants, EventCard, Icon } from '@jeiger/ui';

import { EVENT_CALENDAR_LISTS, type EventCalendarList } from '@jeiger/contracts';

import { glassPanel } from '@/components/events/panels';
import { eventHref, formatEventWhen } from '@/lib/event-form';
import { MY_DONATIONS_PATH } from '@/lib/giving-view';
import { WALLET_PATH } from '@/lib/ticket-view';
import { MY_EVENTS_PAGE_SIZE, myEvents } from '@/lib/server/events';
import { hasSessionCookie } from '@/lib/server/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('events.mine');
  return { title: t('heading'), robots: { index: false, follow: false } };
}

export default async function MyEventsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  if (!(await hasSessionCookie())) redirect(`/login?next=${encodeURIComponent('/events')}`);

  const query = await searchParams;
  const list = toList(query['list']);
  const offset = toOffset(query['offset']);
  const [t, tType, tStatus, locale, page] = await Promise.all([
    getTranslations('events.mine'),
    getTranslations('events.new.type'),
    getTranslations('events.page.status'),
    getLocale(),
    myEvents(list, offset),
  ]);

  const href = (next: { list?: EventCalendarList; offset?: number }): string => {
    const params = new URLSearchParams({ list: next.list ?? list });
    if ((next.offset ?? 0) > 0) params.set('offset', String(next.offset));
    return `/events?${params.toString()}`;
  };

  return (
    // TASK-117s PR-2: the kit's hero row (headline left, actions right), the
    // kit's chips for the lists, and its event cards on the page's glow.
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <h1 className="type-h1 text-pretty">{t('heading')}</h1>
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/events/calendar">
              <Icon name="calendar" />
              {t('calendar')}
            </Link>
          </Button>
          {/*
           * The wallet (P86c). Here because a ticket is for an event and this
           * is the account's event hub, and because a page reachable from
           * nowhere is a page nobody has: the checkout lands on it and the
           * order page links back, which leaves somebody who bought last week
           * with no way in.
           */}
          <Button asChild variant="secondary" size="sm">
            <Link href={WALLET_PATH}>
              <Icon name="qr-code" />
              {t('tickets')}
            </Link>
          </Button>
          {/* TASK-103c · `RSVP-5` — what this account has given, beside what it has bought. */}
          <Button asChild variant="secondary" size="sm">
            <Link href={MY_DONATIONS_PATH}>
              <Icon name="gift" />
              {t('donations')}
            </Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/events/new">
              <Icon name="calendar-plus" />
              {t('create')}
            </Link>
          </Button>
        </div>
      </div>

      <nav aria-label={t('listsLabel')} className="flex flex-wrap gap-2">
        {EVENT_CALENDAR_LISTS.map((name) => (
          <Link
            key={name}
            href={href({ list: name }) as `/events?${string}`}
            aria-current={name === list ? 'page' : undefined}
            // The kit's glass chip, as a link: a selected chip inverts.
            className={chipVariants({ selected: name === list })}
          >
            {t(`lists.${name}`)}
          </Link>
        ))}
      </nav>

      {page.pending !== undefined ? (
        <output className={glassPanel({ className: 'block text-sm text-foreground-muted' })}>
          {t('pending')}
        </output>
      ) : page.items.length === 0 ? (
        <p className={glassPanel({ className: 'block text-sm text-foreground-muted' })}>
          {t(`empty.${list}`)}
        </p>
      ) : (
        // The kit's event card (feature map §11, "event lists"). The list read is
        // the public view, which carries `status` but not PDD §8.1's negotiation
        // state, so the corner shows the status in this language; the eyebrow is
        // the type's own word, coloured only for the two kinds the kit pairs.
        <ul
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
          aria-label={t(`lists.${list}`)}
          data-testid="my-events"
        >
          {page.items.map((event) => (
            <li key={event.id} className="flex">
              <EventCard
                className="w-full"
                headingLevel={2}
                href={eventHref(event.id)}
                event={{
                  id: event.id,
                  title: event.title ?? t('untitled'),
                  ...(event.type === 'meetup' || event.type === 'date' ? { kind: event.type } : {}),
                  when: formatEventWhen(event, locale) ?? t('noDate'),
                }}
                kindLabel={tType(event.type)}
                badge={<Badge size="sm">{tStatus(event.status)}</Badge>}
              />
            </li>
          ))}
        </ul>
      )}

      {page.total <= MY_EVENTS_PAGE_SIZE ? null : (
        <nav aria-label={t('pagination')} className="flex gap-2">
          {offset === 0 ? null : (
            <Button asChild variant="secondary" size="sm">
              <Link
                href={
                  href({ offset: Math.max(0, offset - MY_EVENTS_PAGE_SIZE) }) as `/events?${string}`
                }
              >
                <Icon name="chevron-left" />
                {t('previous')}
              </Link>
            </Button>
          )}
          {offset + MY_EVENTS_PAGE_SIZE >= page.total ? null : (
            <Button asChild variant="secondary" size="sm">
              <Link href={href({ offset: offset + MY_EVENTS_PAGE_SIZE }) as `/events?${string}`}>
                {t('next')}
                <Icon name="chevron-right" />
              </Link>
            </Button>
          )}
        </nav>
      )}
    </div>
  );
}

function toList(value: string | string[] | undefined): EventCalendarList {
  const first = Array.isArray(value) ? value[0] : value;
  return (EVENT_CALENDAR_LISTS as readonly string[]).includes(first ?? '')
    ? (first as EventCalendarList)
    : 'attending';
}

function toOffset(value: string | string[] | undefined): number {
  const first = Array.isArray(value) ? value[0] : value;
  const parsed = Number(first);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}
