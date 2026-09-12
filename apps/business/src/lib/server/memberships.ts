import 'server-only';

/**
 * Which listings this account works at, and what it may do at each.
 *
 * The first read every page in this app makes, and the one everything else is
 * gated on. Backed by `GET /me/businesses` (`TASK-033`), which resolves
 * permissions **per listing** — `GET /me/roles` flattens scope on purpose and
 * is the wrong answer for a dashboard scoped to one business.
 *
 * ## `cache()` is doing real work here
 *
 * React's per-request `cache` means the layout, the sidebar, the page and each
 * Server Action in one render share a single call. Without it a screen with six
 * gated panels makes six identical API requests, and the membership they see
 * could differ mid-render if a grant were revoked in between — which is a page
 * that draws a control it then refuses.
 *
 * A *Server Action* is a separate request and deliberately re-reads: a role
 * revoked while somebody had a form open must not still work when they press
 * the button. `requireMembership` is what every action calls first.
 */

import { cache } from 'react';
import { MyBusinessesSchema, type PermissionKey } from '@jeiger/contracts';

import { can, membershipOf, type Membership } from '@/lib/membership';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export type { Membership };

/**
 * Every listing the caller works at.
 *
 * An empty list is the honest answer for somebody who has not added or claimed
 * a business yet, and is what `/` turns into the onboarding screen. A failure
 * to reach the API is *also* an empty list, which is deliberate: a dashboard
 * that rendered half its navigation because one call failed would be worse than
 * one that says it cannot see anything. The page distinguishes the two with
 * {@link membershipsReachable}.
 */
export const memberships = cache(async (): Promise<readonly Membership[]> => {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const payload = await apiFetch<unknown>({
      path: '/me/businesses',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = MyBusinessesSchema.safeParse(payload);
    return parsed.success ? parsed.data.items : [];
  } catch {
    return [];
  }
});

/**
 * Whether the read above actually answered.
 *
 * Separate from the list because "you work nowhere" and "we could not ask" want
 * different screens, and a single empty array cannot say which. Same
 * per-request cache, so it costs nothing.
 */
export const membershipsReachable = cache(async (): Promise<boolean> => {
  const token = await accessToken();
  if (token === undefined) return false;

  try {
    await apiFetch<unknown>({
      path: '/me/businesses',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return true;
  } catch {
    return false;
  }
});

/** One listing, or `undefined` when the caller does not work there. */
export async function membership(businessId: string): Promise<Membership | undefined> {
  return membershipOf(await memberships(), businessId);
}

/**
 * What a Server Action needs before it writes: a token, a membership, and the
 * permission.
 *
 * All three are re-read rather than trusted from the page that rendered the
 * form. `GET /me/businesses` is cheap — `RbacService` answers from a
 * 60-second Redis cache — and a role revoked while a form was open must not
 * still work when the button is pressed.
 *
 * This is **not** the authorisation. The API re-asks
 * `RbacService.can(userId, permission, businessId)` on the call that follows,
 * which is the check that actually refuses. What this buys is a refusal the
 * user can read, rather than a raw 403 from a fetch.
 */
export async function requireMembership(
  businessId: string,
  permission: PermissionKey,
): Promise<
  | { readonly ok: true; readonly token: string; readonly membership: Membership }
  | { readonly ok: false; readonly reason: 'unauthenticated' | 'not_a_member' | 'forbidden' }
> {
  const token = await accessToken();
  if (token === undefined) return { ok: false, reason: 'unauthenticated' };

  const found = await membership(businessId);
  if (found === undefined) return { ok: false, reason: 'not_a_member' };
  if (!can(found, permission)) return { ok: false, reason: 'forbidden' };

  return { ok: true, token, membership: found };
}

/**
 * The signed-in account's own id.
 *
 * Read from `GET /me/roles`, which answers it for any account and needs no
 * privilege — the posture `GET /me/profile` takes. Used by the inbox to tell
 * "we said this" from "they said this", which is a comparison against a user id
 * rather than against a business.
 *
 * `cache`d per request, and `undefined` when the read fails: a thread that
 * cannot tell which side sent a message renders them all the same way, which is
 * duller than it should be and never wrong.
 */
export const viewerId = cache(async (): Promise<string | undefined> => {
  const token = await accessToken();
  if (token === undefined) return undefined;

  try {
    const payload = await apiFetch<{ userId?: unknown }>({
      path: '/me/roles',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return typeof payload.userId === 'string' ? payload.userId : undefined;
  } catch {
    return undefined;
  }
});
