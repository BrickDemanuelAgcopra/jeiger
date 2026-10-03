/**
 * The organizer console's sections, and the permission each is drawn on
 * (P51 · `GRP-3`, feature map §10 Business/Organizer column).
 *
 * The group twin of `lib/nav.ts`, and it keeps that file's one rule: **a node
 * names a permission, never a role.** "Is this person a Co-Organizer?" has five
 * answers that drift; "may this person manage membership *here*?" has one, and
 * it is the question `RolesGuard` asks on every call. So an Event Host — who
 * holds `permission.event.host` and nothing else — is drawn the overview and
 * nothing else, and no code names that role.
 *
 * A node may name **several** permissions and is drawn when the viewer holds
 * any of them: "Manage" is transfer, close and delete, and the Primary
 * Organizer holds all three while no other role holds any.
 *
 * Hiding a link is presentation. The refusal is the API's, and every Server
 * Action re-reads `GET /me/groups` before it writes.
 */

import type { PermissionKey } from '@jeiger/contracts';

export interface GroupNavNode {
  /** The path segment under `/g/:groupId/`. Empty for the overview. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** Drawn when the viewer holds any of these here. Empty means any organizer. */
  readonly anyOf: readonly PermissionKey[];
}

export const GROUP_NAV: readonly GroupNavNode[] = [
  { segment: '', messageKey: 'groups.nav.overview', anyOf: [] },
  { segment: 'settings', messageKey: 'groups.nav.settings', anyOf: ['permission.group.edit'] },
  {
    segment: 'members',
    messageKey: 'groups.nav.members',
    anyOf: ['permission.membership.manage'],
  },
  {
    segment: 'organizers',
    messageKey: 'groups.nav.organizers',
    anyOf: ['permission.group.roles'],
  },
  {
    segment: 'discussions',
    messageKey: 'groups.nav.discussions',
    anyOf: ['permission.discussion.moderate'],
  },
  /*
   * P88d · `NOT-1`, feature map §32. `permission.group.broadcast`, because that
   * is what `GroupBroadcastAudience.mayBroadcast` asks at this group — never a
   * role list (q693 names the holders; the test derives them).
   */
  {
    segment: 'broadcasts',
    messageKey: 'groups.nav.broadcasts',
    anyOf: ['permission.group.broadcast'],
  },
  /** Saved segments (P100k): the same key, because the API asks `mayBroadcast` for both. */
  {
    segment: 'segments',
    messageKey: 'groups.nav.segments',
    anyOf: ['permission.group.broadcast'],
  },
  {
    segment: 'statistics',
    messageKey: 'groups.nav.statistics',
    anyOf: ['permission.group.analytics'],
  },
  /*
   * TASK-103d · `RSVP-5`, feature map §14 row 7 and §28 row 4. Dues are paid
   * into **one person's** account, so every dues route asks
   * `permission.group.dues`, which only the Primary Organizer holds (q1027).
   */
  { segment: 'dues', messageKey: 'groups.nav.dues', anyOf: ['permission.group.dues'] },
  { segment: 'branding', messageKey: 'groups.nav.branding', anyOf: ['permission.group.edit'] },
  /*
   * P82b · `PAGE-1`, feature map §25 row 5. `permission.group.edit`, because
   * that is what `POST|PUT|DELETE /groups/:id/sponsors` asks — §10's key is
   * described as "Name, description, cover, logo, location, topics, category,
   * links and sponsors" in as many words.
   *
   * Its own node rather than a panel on Branding, because a sponsor is the one
   * thing on this console a **second reader decides**: the strip is a list with
   * an approval state and a reason, and it belongs beside the queue it waits
   * in rather than under a heading about the group's own logo.
   */
  { segment: 'sponsors', messageKey: 'groups.nav.sponsors', anyOf: ['permission.group.edit'] },
  {
    segment: 'manage',
    messageKey: 'groups.nav.manage',
    anyOf: ['permission.group.transfer', 'permission.group.close', 'permission.group.privacy'],
  },
];

/** Whether a node is drawn for a permission list resolved **at this group**. */
export function groupNodeVisible(node: GroupNavNode, permissions: readonly string[]): boolean {
  return node.anyOf.length === 0 || node.anyOf.some((key) => permissions.includes(key));
}

export function visibleGroupNodes(permissions: readonly string[]): readonly GroupNavNode[] {
  return GROUP_NAV.filter((node) => groupNodeVisible(node, permissions));
}

/** `/g/:groupId` and its sections. */
export function groupConsolePath(groupId: string, section = ''): string {
  const suffix = section.length === 0 ? '' : `/${section.replace(/^\/+/u, '')}`;
  return `/g/${encodeURIComponent(groupId)}${suffix}`;
}

/** Where an organizer creates a group. Outside `/g/` because there is no group yet. */
export const NEW_GROUP_PATH = '/groups/new';

/**
 * What the overview says about an approval status, as a message key.
 *
 * §10's workflow is `pending → approved/rejected`, and an organizer waiting on a
 * reviewer needs to know three things the status name does not say: whether
 * anybody can see the group yet, whether they can do anything about it, and
 * whether the decision is final.
 */
export function statusExplanationKey(status: string): string {
  return `groups.statusExplained.${status}`;
}
