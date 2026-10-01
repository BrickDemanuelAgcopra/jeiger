/**
 * The Pro Network console's sections, and the permission each is drawn on
 * (P100f · `NET-1`, feature map §27 row 2 Business/Organizer column "Network
 * dashboard").
 *
 * The network twin of `lib/group-nav.ts`, under the same rule: **a node names
 * a permission, never a role.** Each node names the key its routes ask **at the
 * network** — and the day a second network role carries a narrower key, the
 * table changes and no code learns a role name:
 *
 * | section | the API asks, at the network |
 * |---|---|
 * | profile, groups, admins, organizers, manage | `permission.network.manage` (`NetworksController`) |
 * | broadcasts | `permission.group.broadcast` (`NetworkBroadcastAudience.mayBroadcast`, P100b) |
 * | segments | `permission.group.broadcast` (the same `mayBroadcast`, asked by `/broadcast-segments`, P100e) |
 * | sponsors | `permission.network.manage` (`NetworkSponsorsController`, P100b) |
 * | analytics | `permission.group.analytics` (`NetworkAnalyticsController`, P100c) |
 * | developer | `permission.network.manage` (`NetworkDeveloper*Controller`, P100h) |
 *
 * The broadcast and analytics keys are the group's verbs at a network scope,
 * because that is what the API asks (P100i): the Network Admin role carries
 * both, and a group's organizers hold them at their group, never here.
 *
 * Hiding a link is presentation. The refusal is the API's, and every Server
 * Action re-reads `GET /me/networks` before it writes.
 */

import type { NetworkStatus, PermissionKey } from '@jeiger/contracts';

export interface NetworkNavNode {
  /** The path segment under `/n/:networkId/`. Empty for the overview. */
  readonly segment: string;
  /** The `messages/` key its label is read from. */
  readonly messageKey: string;
  /** Drawn when the viewer holds any of these here. Empty means anybody the console admits. */
  readonly anyOf: readonly PermissionKey[];
}

const MANAGE: readonly PermissionKey[] = ['permission.network.manage'];
const BROADCAST: readonly PermissionKey[] = ['permission.group.broadcast'];
const ANALYTICS: readonly PermissionKey[] = ['permission.group.analytics'];

export const NETWORK_NAV: readonly NetworkNavNode[] = [
  { segment: '', messageKey: 'networks.nav.overview', anyOf: [] },
  { segment: 'profile', messageKey: 'networks.nav.profile', anyOf: MANAGE },
  { segment: 'groups', messageKey: 'networks.nav.groups', anyOf: MANAGE },
  { segment: 'admins', messageKey: 'networks.nav.admins', anyOf: MANAGE },
  { segment: 'organizers', messageKey: 'networks.nav.organizers', anyOf: MANAGE },
  { segment: 'broadcasts', messageKey: 'networks.nav.broadcasts', anyOf: BROADCAST },
  { segment: 'segments', messageKey: 'networks.nav.segments', anyOf: BROADCAST },
  { segment: 'sponsors', messageKey: 'networks.nav.sponsors', anyOf: MANAGE },
  { segment: 'analytics', messageKey: 'networks.nav.analytics', anyOf: ANALYTICS },
  { segment: 'developer', messageKey: 'networks.nav.developer', anyOf: MANAGE },
  { segment: 'manage', messageKey: 'networks.nav.manage', anyOf: MANAGE },
];

export function networkNodeVisible(node: NetworkNavNode, permissions: readonly string[]): boolean {
  return node.anyOf.length === 0 || node.anyOf.some((key) => permissions.includes(key));
}

export function visibleNetworkNodes(permissions: readonly string[]): readonly NetworkNavNode[] {
  return NETWORK_NAV.filter((node) => networkNodeVisible(node, permissions));
}

/** `/n/:networkId` and its sections. */
export function networkConsolePath(networkId: string, section = ''): string {
  const suffix = section.length === 0 ? '' : `/${section.replace(/^\/+/u, '')}`;
  return `/n/${encodeURIComponent(networkId)}${suffix}`;
}

/** Where a network is founded. Outside `/n/` because there is no network yet. */
export const NEW_NETWORK_PATH = '/networks/new';

/**
 * Whether the profile and the group invitations may still change.
 *
 * The API refuses an edit to a `closed` or `rejected` network and gathers
 * groups only while it is `pending` or `approved` (`NetworkGroupsService`'s
 * `GATHERING`), so the console draws neither form for the terminal two. A
 * suspended network may still be edited and still lists its groups, but may
 * not invite one.
 */
export function networkEditable(status: NetworkStatus): boolean {
  return status !== 'closed' && status !== 'rejected';
}

export function networkGathering(status: NetworkStatus): boolean {
  return status === 'pending' || status === 'approved';
}

/** The overview's sentence about an approval status, as a message key. */
export function networkStatusExplanationKey(status: NetworkStatus): string {
  return `networks.statusExplained.${status}`;
}
