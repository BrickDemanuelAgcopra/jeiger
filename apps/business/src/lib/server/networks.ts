import 'server-only';

/**
 * The Pro Network console's reads (P100f · `NET-1`, feature map §27 row 2).
 *
 * `GET /me/networks` is the first read, as `GET /me/groups` is for the group
 * console: which networks this account administers and what it may do **at
 * each**. Every page is gated on that list and every Server Action re-reads it
 * before it writes (`requireNetworkPermission`), so an admin taken off the
 * network while a form was open cannot still press its button.
 *
 * None of this is the authorisation — every route re-asks
 * `RbacService.can(userId, 'permission.network.manage', networkId)`.
 */

import { cache } from 'react';
import {
  GroupNetworkSchema,
  MyNetworksSchema,
  NetworkInvitationListSchema,
  NetworkLocalOrganizerListSchema,
  NetworkMembershipListSchema,
  NetworkSchema,
  RoleAssignmentSchema,
  SponsorListSchema,
  type GroupNetwork,
  type MediaView,
  type MyNetwork,
  type Network,
  type NetworkInvitation,
  type NetworkLocalOrganizer,
  type NetworkMembership,
  type PermissionKey,
  type RoleAssignment,
  type Sponsor,
} from '@jeiger/contracts';
import { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';
import { accessToken } from '@/lib/server/session';

/** Every network this account holds a network role at. Empty on any failure. */
export const myNetworks = cache(async (): Promise<readonly MyNetwork[]> => {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const payload = await apiFetch<unknown>({
      path: '/me/networks',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const result = MyNetworksSchema.safeParse(payload);
    return result.success ? result.data.items : [];
  } catch {
    return [];
  }
});

export async function myNetwork(networkId: string): Promise<MyNetwork | undefined> {
  return (await myNetworks()).find((entry) => entry.id === networkId);
}

/** Presentation only — see the header. */
export function canAtNetwork(network: MyNetwork | undefined, permission: PermissionKey): boolean {
  return network !== undefined && network.permissions.includes(permission);
}

/** What a Server Action needs before it writes, re-read rather than trusted from the page. */
export async function requireNetworkPermission(
  networkId: string,
  permission: PermissionKey,
): Promise<
  | { readonly ok: true; readonly token: string; readonly network: MyNetwork }
  | { readonly ok: false; readonly reason: 'unauthenticated' | 'not_an_admin' | 'forbidden' }
> {
  const token = await accessToken();
  if (token === undefined) return { ok: false, reason: 'unauthenticated' };

  const found = await myNetwork(networkId);
  if (found === undefined) return { ok: false, reason: 'not_an_admin' };
  if (!canAtNetwork(found, permission)) return { ok: false, reason: 'forbidden' };

  return { ok: true, token, network: found };
}

/* --------------------------------------------------------------- the reads */

async function parsed<T>(path: string, schema: z.ZodType<T>): Promise<ReadResult<T>> {
  const result = await readApi<unknown>(path);
  if (!result.ok) return result;
  const checked = schema.safeParse(result.data);
  return checked.success ? { ok: true, data: checked.data } : { ok: false, reason: 'unavailable' };
}

const networkPath = (networkId: string): string => `/networks/${encodeURIComponent(networkId)}`;

/** The network as its admin sees it — a pending one included. */
export const networkDetail = cache(async (networkId: string): Promise<ReadResult<Network>> =>
  parsed(networkPath(networkId), NetworkSchema),
);

/** Every group this network invited, holds or held, oldest invitation first. */
export async function membershipsOf(
  networkId: string,
): Promise<ReadResult<readonly NetworkMembership[]>> {
  const list = await parsed(`${networkPath(networkId)}/groups`, NetworkMembershipListSchema);
  return list.ok ? { ok: true, data: list.data.items } : list;
}

export async function networkAdminsOf(networkId: string): Promise<ReadResult<RoleAssignment[]>> {
  return parsed(`${networkPath(networkId)}/admins`, z.array(RoleAssignmentSchema));
}

/** §27's local organizers — derived from each active group's organizer grants (q908). */
export async function localOrganizersOf(
  networkId: string,
): Promise<ReadResult<readonly NetworkLocalOrganizer[]>> {
  const list = await parsed(
    `${networkPath(networkId)}/organizers`,
    NetworkLocalOrganizerListSchema,
  );
  return list.ok ? { ok: true, data: list.data.items } : list;
}

/**
 * The network's own photos — the only ids `PATCH /networks/:id` accepts as its
 * logo and header. Pending ones included: the gallery widens for an owner.
 */
export async function networkGallery(
  networkId: string,
  limit = 60,
): Promise<ReadResult<MediaView[]>> {
  return readApi<MediaView[]>(
    `/galleries/network/${encodeURIComponent(networkId)}${queryString({ order: 'position', limit })}`,
  );
}

/**
 * The network's sponsors as its admins see them — waiting and rejected ones
 * with their notes (P100b's `GET /networks/:id/sponsors`, P100i's screen).
 */
export async function networkSponsorsOf(
  networkId: string,
): Promise<ReadResult<readonly Sponsor[]>> {
  const list = await parsed(`${networkPath(networkId)}/sponsors`, SponsorListSchema);
  return list.ok ? { ok: true, data: list.data.items } : list;
}

/* ----------------------------------------------- the group console's side */

/** Invitations from networks waiting on this group — its Primary Organizer's to answer. */
export async function networkInvitationsOf(
  groupId: string,
): Promise<ReadResult<readonly NetworkInvitation[]>> {
  const list = await parsed(
    `/groups/${encodeURIComponent(groupId)}/network-invitations`,
    NetworkInvitationListSchema,
  );
  return list.ok ? { ok: true, data: list.data.items } : list;
}

/** The network this group is in now, if any (P100f's narrow read). */
export async function networkOfGroup(groupId: string): Promise<ReadResult<GroupNetwork>> {
  return parsed(`/groups/${encodeURIComponent(groupId)}/network`, GroupNetworkSchema);
}
