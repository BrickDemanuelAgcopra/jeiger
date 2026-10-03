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
import { Badge, Button, cn } from '@jeiger/ui';

import { EVENT_CALENDAR_LISTS, type EventCalendarList } from '@jeiger/contracts';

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
    <div className="flex max-w-3xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="type-h1">{t('heading')}</h1>
        <div className="flex gap-2">
          <Button asChild variant="secondary" size="sm">
            <Link href="/events/calendar">{t('calendar')}</Link>
          </Button>
          {/*
           * The wallet (P86c). Here because a ticket is for an event and this
           * is the account's event hub, and because a page reachable from
           * nowhere is a page nobody has: the checkout lands on it and the
           * order page links back, which leaves somebody who bought last week
           * with no way in.
           */}
          <Button asChild variant="secondary" size="sm">
            <Link href={WALLET_PATH}>{t('tickets')}</Link>
          </Button>
          {/* TASK-103c · `RSVP-5` — what this account has given, beside what it has bought. */}
          <Button asChild variant="secondary" size="sm">
            <Link href={MY_DONATIONS_PATH}>{t('donations')}</Link>
          </Button>
          <Button asChild size="sm">
            <Link href="/events/new">{t('create')}</Link>
          </Button>
        </div>
      </div>

      <nav aria-label={t('listsLabel')} className="flex flex-wrap gap-2">
        {EVENT_CALENDAR_LISTS.map((name) => (
          <Link
            key={name}
            href={href({ list: name }) as `/events?${string}`}
            aria-current={name === list ? 'page' : undefined}
            className={cn(
              'rounded-pill border px-3 py-1 text-sm',
              name === list ? 'border-foreground font-semibold' : 'border-border',
            )}
          >
            {t(`lists.${name}`)}
          </Link>
        ))}
      </nav>

      {page.pending !== undefined ? (
        <output className="block text-sm text-foreground-muted">{t('pending')}</output>
      ) : page.items.length === 0 ? (
        <p className="text-sm text-foreground-muted">{t(`empty.${list}`)}</p>
      ) : (
        <ul className="flex flex-col gap-3" aria-label={t(`lists.${list}`)} data-testid="my-events">
          {page.items.map((event) => (
            <li key={event.id} className="flex flex-col gap-1 rounded-md border border-border p-4">
              <Link
                href={eventHref(event.id)}
                className="font-semibold underline-offset-4 hover:underline"
              >
                {event.title ?? t('untitled')}
              </Link>
              <span className="text-sm text-foreground-muted">
                {formatEventWhen(event, locale) ?? t('noDate')}
              </span>
              <span className="flex flex-wrap gap-2">
                <Badge size="sm">{tType(event.type)}</Badge>
                <Badge size="sm">{tStatus(event.status)}</Badge>
              </span>
            </li>
          ))}
        </ul>
      )}

      {page.total <= MY_EVENTS_PAGE_SIZE ? null : (
        <nav aria-label={t('pagination')} className="flex gap-3 text-sm">
          {offset === 0 ? null : (
            <Link
              href={
                href({ offset: Math.max(0, offset - MY_EVENTS_PAGE_SIZE) }) as `/events?${string}`
              }
              className="underline"
            >
              {t('previous')}
            </Link>
          )}
          {offset + MY_EVENTS_PAGE_SIZE >= page.total ? null : (
            <Link
              href={href({ offset: offset + MY_EVENTS_PAGE_SIZE }) as `/events?${string}`}
              className="underline"
            >
              {t('next')}
            </Link>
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
