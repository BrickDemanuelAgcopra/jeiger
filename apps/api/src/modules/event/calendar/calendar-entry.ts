/**
 * What an event looks like in somebody else's calendar (`EVT-9`): the one
 * projection the `.ics` export, the personal feed and the Google Calendar sync
 * all write, so the three never disagree about a title, a place or a link.
 *
 * **The meeting link is in it only when `online` grants it** — the caller passes
 * `EventOnlineAccess.accessFor` for the calendar's owner, so a link hidden until
 * RSVP stays hidden in a subscribed calendar too. The event page's URL is always
 * there, so the entry leads back to JEIGER, where the rest of the event lives.
 */

import type { OnlineAccessView } from '@jeiger/contracts';

import type { EventRow } from '../entities/event.entity.js';

const MS_PER_MINUTE = 60_000;

export interface CalendarEntry {
  readonly eventId: string;
  readonly title: string;
  readonly description: string;
  readonly location: string | undefined;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly timezone: string;
  readonly url: string;
  readonly cancelled: boolean;
  readonly updatedAt: Date;
}

/** Only an event with a start and a duration can be placed in a calendar. */
export function isCalendarPlaceable(
  event: EventRow,
): event is EventRow & { startsAt: Date; durationMin: number } {
  return event.startsAt !== null && event.durationMin !== null;
}

export function calendarEntryFor(
  event: EventRow & { startsAt: Date; durationMin: number },
  online: OnlineAccessView | null,
  webBaseUrl: string,
): CalendarEntry {
  const url = new URL(`/events/${event.id}`, webBaseUrl).toString();
  const lines: string[] = [];
  if (event.status === 'cancelled') {
    lines.push(`Cancelled${event.cancelReason === null ? '' : `: ${event.cancelReason}`}`, '');
  }
  if (event.description !== null && event.description.length > 0) lines.push(event.description, '');
  if (online !== null) {
    if (online.url === null) {
      lines.push('Online: the joining link is shown on the event page once you RSVP.');
    } else {
      lines.push(`Join online: ${online.url}`);
      if (online.password !== null) lines.push(`Password: ${online.password}`);
      if (online.instructions !== null) lines.push(online.instructions);
    }
    lines.push('');
  }
  lines.push(url);

  const place = [event.address, event.directions].filter(
    (part): part is string => part !== null && part.length > 0,
  );
  return {
    eventId: event.id,
    title: event.title ?? 'JEIGER event',
    description: lines.join('\n'),
    location: place.length > 0 ? place[0] : event.format === 'online' ? 'Online' : undefined,
    startsAt: event.startsAt,
    endsAt: new Date(event.startsAt.getTime() + event.durationMin * MS_PER_MINUTE),
    timezone: event.timezone ?? 'UTC',
    url,
    cancelled: event.status === 'cancelled',
    updatedAt: event.updatedAt,
  };
}
