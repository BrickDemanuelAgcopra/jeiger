import 'server-only';

/**
 * A group's and a Pro Network's broadcasts, as the organizer console reads
 * them (`NOT-1`, `SOC-4`; P88d · TASK-088d over P88a's API; the network's
 * P100i over P100b; feature map §32).
 *
 * Each page is gated on `permission.group.broadcast` at its subject — the key
 * `GroupBroadcastAudience.mayBroadcast` and `NetworkBroadcastAudience.mayBroadcast`
 * ask — and every read here is the API's to refuse. `organizer_broadcasts`
 * ships off and is asked in the service, so `rules.open` decides whether a
 * composer is drawn; the history is never gated.
 */

import {
  BROADCAST_CUSTOM_MAX,
  BroadcastAudiencePreviewSchema,
  BroadcastListSchema,
  BroadcastRulesSchema,
  GroupMemberListSchema,
  type BroadcastList,
  type BroadcastRules,
  type GroupMember,
} from '@jeiger/contracts';

import type { ConsoleBroadcastSubject } from '@/lib/broadcast-form';
import { readApi, type ReadResult } from '@/lib/server/read';

/** The directory's own page ceiling (`@Max(100)` on the members query). */
const MEMBER_PAGE = 100;

const query = (subject: ConsoleBroadcastSubject): URLSearchParams =>
  new URLSearchParams({ subjectType: subject.type, subjectId: subject.id });

export async function broadcastRules(): Promise<ReadResult<BroadcastRules>> {
  return readApi('/broadcasts/rules', BroadcastRulesSchema);
}

export async function broadcastsOf(
  subject: ConsoleBroadcastSubject,
): Promise<ReadResult<BroadcastList>> {
  return readApi(`/broadcasts?${query(subject).toString()}`, BroadcastListSchema);
}

/**
 * How many people `members` would reach now — `null` when the API will not
 * say. A network's is each active member of its groups **once** (P100b).
 */
export async function membersAudienceCount(
  subject: ConsoleBroadcastSubject,
): Promise<number | null> {
  const params = query(subject);
  params.set('audience', 'members');
  const preview = await readApi(
    `/broadcasts/audience?${params.toString()}`,
    BroadcastAudiencePreviewSchema,
  );
  return preview.ok ? preview.data.count : null;
}

/**
 * The active members a custom segment may name, up to the most one segment
 * carries (`BROADCAST_CUSTOM_MAX`). Read a page at a time from the member
 * directory, which is member-visible; `null` when it cannot be read, so the
 * picker says so rather than offering nobody. `total` is the directory's own
 * count, so a picker that lists fewer says so (PRD §12 q704).
 */
export async function pickableMembers(
  groupId: string,
): Promise<{ readonly items: readonly GroupMember[]; readonly total: number } | null> {
  const people: GroupMember[] = [];
  let total = 0;
  for (let offset = 0; offset < BROADCAST_CUSTOM_MAX; offset += MEMBER_PAGE) {
    const params = new URLSearchParams({
      status: 'active',
      limit: String(MEMBER_PAGE),
      offset: String(offset),
    });
    // oxlint-disable-next-line no-await-in-loop -- each page's offset follows the last
    const page = await readApi(
      `/groups/${encodeURIComponent(groupId)}/members?${params.toString()}`,
      GroupMemberListSchema,
    );
    if (!page.ok) return offset === 0 ? null : { items: people, total };
    total = page.data.total;
    people.push(...page.data.items);
    if (page.data.items.length < MEMBER_PAGE || people.length >= page.data.total) break;
  }
  return { items: people.slice(0, BROADCAST_CUSTOM_MAX), total };
}
