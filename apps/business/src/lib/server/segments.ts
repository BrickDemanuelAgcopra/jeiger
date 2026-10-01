import 'server-only';

/**
 * A group's and a Pro Network's saved segments, and what their builder offers
 * (P100k · TASK-100k over P100e's `/broadcast-segments`; `NET-1`, feature map
 * §27 row 3; ADR-140).
 *
 * Every read is the API's to refuse: the segment routes ask the subject's
 * `mayBroadcast` (`permission.group.broadcast` at the group or the network),
 * and the page is gated on the same key. The list, a read and a delete are not
 * behind `broadcast_segments`; a count and a save are, which is why a page
 * asks the flag itself (`myFlagsOf`) before drawing a builder.
 *
 * The **choices** are the boxes a builder draws for rules whose values name
 * something — a network's groups, the subject's events, the interests
 * catalogue. Each is read from its owner; one that cannot be read is `null`
 * so the builder says so rather than offering nothing.
 */

import {
  CatalogItemSchema,
  GroupEventPageSchema,
  SegmentCountSchema,
  SegmentListSchema,
  SegmentViewSchema,
  type GroupEventSummary,
  type SegmentCount,
  type SegmentList,
  type SegmentView,
} from '@jeiger/contracts';
import { z } from 'zod';

import type { ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import { membershipsOf } from '@/lib/server/networks';
import { readApi, type ReadResult } from '@/lib/server/read';

const BASE = '/broadcast-segments';

/**
 * How many upcoming and how many past events each group offers the
 * `rsvp_status` rule. A wire page (`@Max(100)`), not a product rule: the rule
 * is about one event, and the newest are the ones a campaign follows up.
 */
const EVENTS_PER_WINDOW = 50;

export async function segmentsOf(
  subject: ConsoleBroadcastSubject,
): Promise<ReadResult<SegmentList>> {
  const query = new URLSearchParams({ subjectType: subject.type, subjectId: subject.id });
  return readApi(`${BASE}?${query.toString()}`, SegmentListSchema);
}

export async function segmentOf(segmentId: string): Promise<ReadResult<SegmentView>> {
  return readApi(`${BASE}/${encodeURIComponent(segmentId)}`, SegmentViewSchema);
}

/** How many members a saved segment matches now — behind the flag. */
export async function savedSegmentCount(segmentId: string): Promise<ReadResult<SegmentCount>> {
  return readApi(`${BASE}/${encodeURIComponent(segmentId)}/count`, SegmentCountSchema);
}

/**
 * The composer's saved segments, by name — `undefined` when they cannot be
 * read, so the composer offers no segment rather than an empty list.
 */
export async function composerSegments(
  subject: ConsoleBroadcastSubject,
): Promise<readonly { readonly id: string; readonly name: string }[] | undefined> {
  const list = await segmentsOf(subject);
  return list.ok ? list.data.items.map(({ id, name }) => ({ id, name })) : undefined;
}

/** One event the `rsvp_status` rule may name, with the group it is at. */
export interface SegmentEventChoice {
  readonly id: string;
  readonly title: string | null;
  readonly startsAt: string | null;
  readonly groupName: string | null;
}

export interface SegmentChoice {
  readonly key: string;
  readonly label: string;
}

export interface SegmentChoices {
  /** A network's active groups; `undefined` for a group (no `group` rule). */
  readonly groups?: readonly SegmentChoice[] | null;
  readonly events: readonly SegmentEventChoice[] | null;
  readonly interests: readonly SegmentChoice[] | null;
}

async function groupEvents(
  groupId: string,
  groupName: string | null,
): Promise<readonly SegmentEventChoice[] | null> {
  const read = async (when: 'upcoming' | 'past'): Promise<readonly GroupEventSummary[] | null> => {
    const query = new URLSearchParams({ when, limit: String(EVENTS_PER_WINDOW) });
    const page = await readApi(
      `/groups/${encodeURIComponent(groupId)}/events?${query.toString()}`,
      GroupEventPageSchema,
    );
    return page.ok ? page.data.items : null;
  };
  const [upcoming, past] = await Promise.all([read('upcoming'), read('past')]);
  if (upcoming === null && past === null) return null;
  return [...(upcoming ?? []), ...(past ?? [])].map((event) => ({
    id: event.id,
    title: event.title,
    startsAt: event.startsAt,
    groupName,
  }));
}

async function interestChoices(locale: string): Promise<readonly SegmentChoice[] | null> {
  const items = await readApi(
    `/taxonomy/catalogs/interests?${new URLSearchParams({ locale }).toString()}`,
    z.array(CatalogItemSchema),
  );
  if (!items.ok) return null;
  return items.data
    .filter((item) => item.status === 'active')
    .toSorted((a, b) => a.position - b.position)
    .map((item) => ({ key: item.key, label: item.label }));
}

/**
 * The builder's boxes for one subject. A network's events are its active
 * groups' (an event counts for the network through its group, ADR-140 §2) —
 * a group whose events this admin may not list simply offers none (q949).
 */
export async function segmentChoices(
  subject: ConsoleBroadcastSubject,
  locale: string,
): Promise<SegmentChoices> {
  const interests = interestChoices(locale);
  if (subject.type === 'group') {
    return { events: await groupEvents(subject.id, null), interests: await interests };
  }

  const memberships = await membershipsOf(subject.id);
  if (!memberships.ok) return { groups: null, events: null, interests: await interests };
  const active = memberships.data.filter((row) => row.status === 'active');
  const perGroup = await Promise.all(active.map((row) => groupEvents(row.groupId, row.groupName)));
  return {
    groups: active.map((row) => ({ key: row.groupId, label: row.groupName })),
    events: perGroup.flatMap((events) => events ?? []),
    interests: await interests,
  };
}
