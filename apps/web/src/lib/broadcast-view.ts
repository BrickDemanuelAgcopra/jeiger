/**
 * Organizer broadcasts, as this app draws them (`NOT-1`, `SOC-4`; P88d ·
 * TASK-088d over P88a's API; feature map §32; ADR-112).
 *
 * Pure — no fetch, no cookie — so the pages, the composer (a Client
 * Component) and the unit tests share one copy. What the API decides is not
 * restated here: which audiences a subject answers is
 * `BROADCAST_AUDIENCES_BY_SUBJECT`, the lengths are `GET /broadcasts/rules`,
 * and who is in an audience is the count the API sent.
 */

import {
  BROADCAST_AUDIENCES_BY_SUBJECT,
  broadcastPath,
  type AttendanceRow,
  type BroadcastAudienceKind,
  type BroadcastSubjectType,
  type OrganizerWaitlistEntry,
} from '@jeiger/contracts';

/** The event composer and its campaign list. */
export function eventBroadcastsHref(eventId: string): string {
  return `/events/${encodeURIComponent(eventId)}/broadcasts`;
}

/** Where a recipient reads one — the notification's deep link, as a route. */
export function receivedBroadcastHref(broadcastId: string): string {
  return broadcastPath(encodeURIComponent(broadcastId));
}

/**
 * The audiences with a count — every one a subject answers except `custom`
 * (a hand-picked list) and `segment` (a saved segment, counted by its own
 * route). An event answers no `segment` (q930), so this app's only composer
 * never offers one; the organizer console's group and network composers do
 * (P100k, PRD §12 q948).
 */
export function ruleAudiencesOf(
  subjectType: BroadcastSubjectType,
): readonly Exclude<BroadcastAudienceKind, 'custom' | 'segment'>[] {
  return BROADCAST_AUDIENCES_BY_SUBJECT[subjectType].filter(
    (kind): kind is Exclude<BroadcastAudienceKind, 'custom' | 'segment'> =>
      kind !== 'custom' && kind !== 'segment',
  );
}

/**
 * The CSV relay. A link rather than a Server Action because a download is a
 * GET the browser saves; the route handler adds the session the browser never
 * holds.
 */
export function broadcastExportHref(
  subjectType: BroadcastSubjectType,
  subjectId: string,
  audience: Exclude<BroadcastAudienceKind, 'custom'>,
): string {
  const query = new URLSearchParams({ subjectType, subjectId, audience });
  return `/api/broadcasts/export?${query.toString()}`;
}

/** One person the custom picker may tick. */
export interface PickablePerson {
  readonly userId: string;
  readonly displayName: string | null;
  /** Which of the event's lists they are on, for the row's label. */
  readonly list: 'going' | 'maybe' | 'waitlist';
}

/** The queue statuses the API counts as the live waitlist (`waiting`, `offered`). */
const LIVE_QUEUE = new Set(['waiting', 'offered']);

/**
 * The people an event's custom segment may name: its attendees (Going or
 * Maybe) and its live queue — the population `EventBroadcastAudience.among`
 * accepts. An RSVP wins over a queue entry for the same account, as it does in
 * the API's `NOT EXISTS`, so nobody is listed twice.
 *
 * Built from two reads the organizer's other consoles already make (the door
 * list and the queue). A host may read the door and not the queue, and then
 * the picker simply offers the attendees; the API is what refuses an outsider.
 */
export function eventPickablePeople(
  attendance: readonly AttendanceRow[],
  queue: readonly OrganizerWaitlistEntry[],
): readonly PickablePerson[] {
  const seen = new Set<string>();
  const people: PickablePerson[] = [];
  for (const row of attendance) {
    if (row.rsvpStatus !== 'going' && row.rsvpStatus !== 'maybe') continue;
    if (seen.has(row.userId)) continue;
    seen.add(row.userId);
    people.push({ userId: row.userId, displayName: row.displayName, list: row.rsvpStatus });
  }
  for (const entry of queue) {
    if (!LIVE_QUEUE.has(entry.status) || seen.has(entry.userId)) continue;
    seen.add(entry.userId);
    people.push({ userId: entry.userId, displayName: entry.displayName, list: 'waitlist' });
  }
  return people;
}

/**
 * The form's controls, named once so the composer that writes them and the
 * action that reads them cannot disagree (P85f's survey rule).
 */
export const BROADCAST_FIELDS = {
  subjectType: 'subjectType',
  subjectId: 'subjectId',
  audience: 'audience',
  userIds: 'userIds',
  title: 'title',
  body: 'body',
  idempotencyKey: 'idempotencyKey',
} as const;

/** Where the composer goes after a send, and what the page says there. */
export const BROADCAST_SENT_PARAM = 'sent';
