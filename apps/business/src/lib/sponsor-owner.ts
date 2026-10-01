/**
 * Whose sponsors a console screen edits (P82b's group, P100i's Pro Network —
 * feature map §25 row 5 "Sponsors (group / network / global)", §27 row 2).
 *
 * Pure — imported by the Client Component that writes the hidden field, the
 * actions that read it and the tests. The owner's id rides in a field named
 * after its type (`groupId` or `networkId`), so a form bound to one owner is
 * never read as the other's, and a form carrying both, or neither, names
 * nobody.
 */

import type { PermissionKey } from '@jeiger/contracts';

import { groupConsolePath } from '@/lib/group-nav';
import { networkConsolePath } from '@/lib/network-nav';

export type SponsorOwnerType = 'group' | 'network';

export interface SponsorOwner {
  readonly type: SponsorOwnerType;
  readonly id: string;
}

export const SPONSOR_OWNER_FIELD: Readonly<Record<SponsorOwnerType, string>> = {
  group: 'groupId',
  network: 'networkId',
};

/**
 * The key each owner's routes ask at the owner: a group's
 * `GroupBrandingController` asks `permission.group.edit`, a network's
 * `NetworkSponsorsController` `permission.network.manage` — the network is not
 * a group.
 */
export const SPONSOR_PERMISSION: Readonly<Record<SponsorOwnerType, PermissionKey>> = {
  group: 'permission.group.edit',
  network: 'permission.network.manage',
};

/** The owner the form names — exactly one of the two fields, or nobody. */
export function sponsorOwnerOf(form: FormData): SponsorOwner | undefined {
  const named = (['group', 'network'] as const).flatMap((type) => {
    const value = form.get(SPONSOR_OWNER_FIELD[type]);
    return typeof value === 'string' && value.length > 0 ? [{ type, id: value }] : [];
  });
  return named.length === 1 ? named[0] : undefined;
}

/** The API's sponsor routes for the owner. */
export function sponsorsApiPath(owner: SponsorOwner): string {
  const base = owner.type === 'group' ? 'groups' : 'networks';
  return `/${base}/${encodeURIComponent(owner.id)}/sponsors`;
}

/** The console section itself. */
export function sponsorsConsolePath(owner: SponsorOwner): string {
  return owner.type === 'group'
    ? groupConsolePath(owner.id, 'sponsors')
    : networkConsolePath(owner.id, 'sponsors');
}

/** The `messages/` namespace a screen's sponsor copy is worded from. */
export function sponsorMessages(type: SponsorOwnerType): string {
  return type === 'group' ? 'groups.sponsors' : 'networks.sponsors';
}
