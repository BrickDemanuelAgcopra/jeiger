'use server';

/**
 * The Pro Network console's writes, and the group console's answers to a
 * network (P100f · `NET-1`; feature map §27 row 2 "Network dashboard").
 *
 * | Action | Route | Gate |
 * |---|---|---|
 * | found | `POST /networks` | `@Requires('network.create')` — flag `pro_networks` + the plan |
 * | profile, images | `PATCH /networks/:id` | `permission.network.manage` at the network |
 * | invite, remove a group | `POST /networks/:id/groups`, `DELETE …/groups/:groupId` | the same |
 * | add, remove an admin | `POST /networks/:id/admins`, `DELETE …/admins/:assignmentId` | the same |
 * | close | `DELETE /networks/:id` | the same |
 * | accept, decline, leave | `POST /groups/:groupId/network-invitations/:id/accept\|decline`, `POST /groups/:groupId/network/leave` | `permission.group.transfer` at the group — its Primary Organizer (q907) |
 *
 * Each action asks the same key through `authoriseNetwork`/`authoriseGroup`
 * first, so a refusal arrives as a sentence on the form; the API's check is
 * still the one that refuses.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  IdSchema,
  NetworkCreateInputSchema,
  NetworkUpdateInputSchema,
  type NetworkMembership,
  type PermissionKey,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authoriseAccount, authoriseGroup, authoriseNetwork } from '@/actions/guard';
import { groupConsolePath } from '@/lib/group-nav';
import { networkConsolePath } from '@/lib/network-nav';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE: PermissionKey = 'permission.network.manage';
const GROUP_OWNER: PermissionKey = 'permission.group.transfer';

/** How many link rows the profile form offers. The API decides how many may be filled. */
const LINK_ROWS = 3;

/* ------------------------------------------------------------------ helpers */

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function optional(form: FormData, name: string): string | undefined {
  const value = text(form, name);
  return value.length === 0 ? undefined : value;
}

/** An empty box clears the field — `null` on the wire, which `PATCH` reads as "clear". */
function nullable(form: FormData, name: string): string | null {
  return optional(form, name) ?? null;
}

function socialLinks(form: FormData): { label: string; url: string }[] {
  const links: { label: string; url: string }[] = [];
  for (let row = 0; row < LINK_ROWS; row += 1) {
    const label = text(form, `socialLabel${row}`);
    const url = text(form, `socialUrl${row}`);
    if (label.length === 0 && url.length === 0) continue;
    links.push({ label, url });
  }
  return links;
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(text(form, name));
  return parsed.success ? parsed.data : null;
}

const networkPath = (networkId: string): string => `/networks/${encodeURIComponent(networkId)}`;

async function send<T>(
  token: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  return apiFetch<T>({
    method,
    path,
    ...(body === undefined ? {} : { body }),
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
}

/** Authorise at the network in the form, call, revalidate the console. */
async function networkWrite<T>(
  form: FormData,
  call: (networkId: string, token: string) => Promise<T>,
): Promise<ActionResult<T>> {
  const networkId = idOf(form, 'networkId');
  if (networkId === null) {
    return failure('That network could not be found.', { code: 'not_found' });
  }

  const allowed = await authoriseNetwork(form, networkId, MANAGE);
  if (!allowed.ok) return allowed;

  try {
    const result = await call(networkId, allowed.token);
    // Both: the page that posted is dynamic, so `revalidatePath` alone has no
    // entry to expire and the router would keep its payload (P85e's rule).
    revalidatePath(networkConsolePath(networkId), 'layout');
    refresh();
    return success(result);
  } catch (error) {
    return apiFailure(error);
  }
}

/** The same for the group console's answers, at the group's Primary Organizer's verb. */
async function groupOwnerWrite<T>(
  form: FormData,
  call: (groupId: string, token: string) => Promise<T>,
): Promise<ActionResult<T>> {
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be found.', { code: 'not_found' });

  const allowed = await authoriseGroup(form, groupId, GROUP_OWNER);
  if (!allowed.ok) return allowed;

  try {
    const result = await call(groupId, allowed.token);
    revalidatePath(groupConsolePath(groupId), 'layout');
    // The network's picker card counts active groups.
    revalidatePath('/');
    refresh();
    return success(result);
  } catch (error) {
    return apiFailure(error);
  }
}

/* ------------------------------------------------------------------- found */

/**
 * `POST /networks` — lands `pending` until an administrator approves it, and
 * makes the founder its first Network Admin.
 *
 * ## The two refusals `can()` gives are explained, not relayed
 *
 * `network.create` is behind the `pro_networks` flag (seeded off) and a plan
 * cell no default plan grants, so on a fresh deployment every founding is
 * refused — at step `flag` until an administrator turns Pro Networks on, then
 * at `plan`. Each gets its own sentence; neither names a plan, because which
 * plan sells it is the catalogue's business.
 */
export async function createNetworkAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const allowed = await authoriseAccount(form);
  if (!allowed.ok) return allowed;

  const links = socialLinks(form);
  const parsed = NetworkCreateInputSchema.safeParse({
    name: text(form, 'name'),
    slug: optional(form, 'slug'),
    description: optional(form, 'description'),
    websiteUrl: optional(form, 'websiteUrl'),
    ...(links.length === 0 ? {} : { socialLinks: links }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  let networkId: string;
  try {
    const created = await send<{ id: string }>(
      allowed.token,
      'POST',
      '/networks',
      Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)),
    );
    networkId = created.id;
  } catch (error) {
    if (error instanceof ApiError && error.denyReason === 'flag') {
      return failure('Pro Networks are not available yet.', { code: 'flag' });
    }
    if (error instanceof ApiError && error.denyReason === 'plan') {
      return failure(
        'Your account’s plan does not include founding a Pro Network. It needs a plan that ' +
          'grants it.',
        { code: 'plan' },
      );
    }
    return apiFailure(error);
  }

  revalidatePath('/');
  redirect(networkConsolePath(networkId));
}

/* ----------------------------------------------------------------- profile */

export async function updateNetworkProfileAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = NetworkUpdateInputSchema.safeParse({
    name: text(form, 'name'),
    slug: text(form, 'slug'),
    description: nullable(form, 'description'),
    websiteUrl: nullable(form, 'websiteUrl'),
    socialLinks: socialLinks(form),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the highlighted fields.');

  return networkWrite(form, async (networkId, token) => {
    await send(token, 'PATCH', networkPath(networkId), parsed.data);
    revalidatePath('/');
    return null;
  });
}

/** The logo and the header — each one of the network's own photos, or none. */
export async function setNetworkImagesAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const parsed = NetworkUpdateInputSchema.safeParse({
    logoMediaId: nullable(form, 'logoMediaId'),
    headerMediaId: nullable(form, 'headerMediaId'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose one of the network’s photos.');

  return networkWrite(form, async (networkId, token) => {
    await send(token, 'PATCH', networkPath(networkId), parsed.data);
    return null;
  });
}

/* ------------------------------------------------------------------ groups */

/**
 * Invite a group, named by its id or by the address its page has.
 *
 * `POST /networks/:id/groups` takes an id, and an organizer knows a group by
 * its URL — so a non-id is looked up through `GET /groups/:idOrSlug` first,
 * as this admin. A group they may not see is "no such group", which is what
 * the invitation would have said too.
 */
export async function inviteNetworkGroupAction(
  _previous: ActionResult<NetworkMembership> | undefined,
  form: FormData,
): Promise<ActionResult<NetworkMembership>> {
  const named = text(form, 'group');
  if (named.length === 0) {
    return failure('Name the group to invite.', {
      fieldErrors: [{ path: 'group', code: 'required', message: 'Required.' }],
      code: 'validation_failed',
    });
  }

  return networkWrite(form, async (networkId, token) => {
    const groupId = await groupIdFor(named, token);
    return send<NetworkMembership>(token, 'POST', `${networkPath(networkId)}/groups`, {
      groupId,
    });
  });
}

/** The id itself, or the id of the group whose URL this is. */
async function groupIdFor(named: string, token: string): Promise<string> {
  const asId = IdSchema.safeParse(named);
  if (asId.success) return asId.data;

  const slug = named.replace(/^.*\/groups\//u, '').replace(/[/?#].*$/u, '');
  const found = await apiFetch<{ readonly id?: unknown }>({
    path: `/groups/${encodeURIComponent(slug)}`,
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
  const id = IdSchema.safeParse(found.id);
  if (!id.success) {
    throw new ApiError(404, {
      code: 'not_found',
      message: 'No group has that address.',
      fieldErrors: [],
    });
  }
  return id.data;
}

/** Withdraw an invitation, or take a group out of the network. */
export async function removeNetworkGroupAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const groupId = idOf(form, 'groupId');
  if (groupId === null) return failure('That group could not be found.', { code: 'not_found' });

  return networkWrite(form, async (networkId, token) => {
    await send(token, 'DELETE', `${networkPath(networkId)}/groups/${encodeURIComponent(groupId)}`);
    return null;
  });
}

/* ------------------------------------------------------------------ admins */

export async function addNetworkAdminAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const userId = idOf(form, 'userId');
  if (userId === null) {
    return failure('Enter the account id of the person to add.', {
      fieldErrors: [{ path: 'userId', code: 'invalid', message: 'An account id.' }],
      code: 'validation_failed',
    });
  }

  return networkWrite(form, async (networkId, token) => {
    await send(token, 'POST', `${networkPath(networkId)}/admins`, { userId });
    return null;
  });
}

export async function removeNetworkAdminAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const assignmentId = idOf(form, 'assignmentId');
  if (assignmentId === null) return failure('That admin could not be identified.');

  return networkWrite(form, async (networkId, token) => {
    await send(
      token,
      'DELETE',
      `${networkPath(networkId)}/admins/${encodeURIComponent(assignmentId)}`,
    );
    return null;
  });
}

/* ------------------------------------------------------------------- close */

/**
 * Close the network — terminal, and every group in it is let go. The form's
 * confirmation is required here, before anything is sent.
 */
export async function closeNetworkAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  if (form.get('confirm') === null) {
    return failure('Tick the box to confirm. Closing a network cannot be undone.', {
      fieldErrors: [{ path: 'confirm', code: 'required', message: 'Required.' }],
      code: 'validation_failed',
    });
  }

  const result = await networkWrite(form, async (networkId, token) => {
    await send(token, 'DELETE', networkPath(networkId));
    return null;
  });
  if (!result.ok) return result;

  revalidatePath('/');
  redirect('/');
}

/* ------------------------------------------------- the group console's side */

export async function acceptNetworkInvitationAction(
  _previous: ActionResult<NetworkMembership> | undefined,
  form: FormData,
): Promise<ActionResult<NetworkMembership>> {
  const invitationId = idOf(form, 'invitationId');
  if (invitationId === null) return failure('That invitation could not be identified.');

  return groupOwnerWrite(form, async (groupId, token) =>
    send<NetworkMembership>(
      token,
      'POST',
      `/groups/${encodeURIComponent(groupId)}/network-invitations/${encodeURIComponent(invitationId)}/accept`,
    ),
  );
}

export async function declineNetworkInvitationAction(
  _previous: ActionResult<NetworkMembership> | undefined,
  form: FormData,
): Promise<ActionResult<NetworkMembership>> {
  const invitationId = idOf(form, 'invitationId');
  if (invitationId === null) return failure('That invitation could not be identified.');

  return groupOwnerWrite(form, async (groupId, token) =>
    send<NetworkMembership>(
      token,
      'POST',
      `/groups/${encodeURIComponent(groupId)}/network-invitations/${encodeURIComponent(invitationId)}/decline`,
    ),
  );
}

export async function leaveNetworkAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  if (form.get('confirm') === null) {
    return failure('Tick the box to confirm.', {
      fieldErrors: [{ path: 'confirm', code: 'required', message: 'Required.' }],
      code: 'validation_failed',
    });
  }

  return groupOwnerWrite(form, async (groupId, token) => {
    await send(token, 'POST', `/groups/${encodeURIComponent(groupId)}/network/leave`);
    return null;
  });
}
