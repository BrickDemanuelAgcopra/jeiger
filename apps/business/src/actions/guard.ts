import 'server-only';

/**
 * What every Server Action in this app does before it writes.
 *
 * Four checks, in this order, and each one is refusing a different thing:
 *
 * 1. **Same origin.** A cross-site form post carries an `Origin` that is not
 *    this app's. Checked first because it is free.
 * 2. **CSRF.** The hidden field has to match the cookie *and* carry this
 *    server's signature. `SameSite=Lax` already refuses most of this; the token
 *    covers the rest, including a same-site subdomain that should not be able
 *    to post here.
 * 3. **A session.** No access token, no write.
 * 4. **The permission, at this listing.** `requireMembership` re-reads
 *    `GET /me/businesses` rather than trusting the page that rendered the form:
 *    a role revoked while somebody had a form open must not still work when
 *    they press the button.
 *
 * ## None of this is the authorisation
 *
 * The API re-asks `RbacService.can(userId, permission, businessId)` on the call
 * that follows, and that is the check that refuses. What this buys is a
 * refusal the person can *read* — "you do not hold permission.business.edit" on
 * the form — rather than a raw 403 from a fetch, and a write that never leaves
 * the building when it was never going to be allowed.
 *
 * P33's second acceptance criterion is asserted against both halves: the
 * browser test forces the action anyway and gets this refusal, and then calls
 * the API directly with the same account's token and gets the 403.
 */

import type { PermissionKey } from '@jeiger/contracts';

import { failure, type ActionFailure } from '@/actions/action-result';
import type { Membership } from '@/lib/membership';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { requireMembership } from '@/lib/server/memberships';
import { requireGroupPermission } from '@/lib/server/groups';
import { requireNetworkPermission } from '@/lib/server/networks';
import { requireOrganizationPermission } from '@/lib/server/organizations';
import { accessToken } from '@/lib/server/session';

export interface Authorised {
  readonly token: string;
  /** The listing this write is scoped to. */
  readonly membership: Membership;
}

export type GuardResult = { readonly ok: true; readonly auth: Authorised } | ActionFailure;

/**
 * @param form the submitted `FormData`, for the CSRF field.
 * @param businessId the listing in the URL — never one the form supplied, which
 * would be a write scoped by whatever the browser felt like sending.
 */
export async function authorise(
  form: FormData,
  businessId: string,
  permission: PermissionKey,
): Promise<GuardResult> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const allowed = await requireMembership(businessId, permission);
  if (!allowed.ok) {
    if (allowed.reason === 'unauthenticated') {
      return failure('Your session has ended. Sign in again.', { code: 'unauthenticated' });
    }
    if (allowed.reason === 'not_a_member') {
      return failure('You do not work at that business.', { code: 'forbidden' });
    }
    return failure(`You do not hold ${permission}, which this action requires.`, {
      code: 'forbidden',
    });
  }

  return { ok: true, auth: { token: allowed.token, membership: allowed.membership } };
}

/**
 * The same three checks without a listing, for an action about the *account*
 * rather than about a business — signing out, changing the dashboard language.
 *
 * There is no permission to check, which is why it is a separate function
 * rather than a nullable argument: a caller that passed `null` by mistake would
 * get an unguarded write out of the function whose job is guarding.
 */
export async function authoriseAccount(
  form: FormData,
): Promise<{ readonly ok: true; readonly token: string } | ActionFailure> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Your session has ended. Sign in again.', { code: 'unauthenticated' });
  }

  return { ok: true, token };
}

/**
 * The same four checks for a **group** (P51 · `GRP-3`).
 *
 * The permission is asked at the group's scope, re-read from `GET /me/groups`,
 * and the group is the one in the URL the action was bound to — never one the
 * form supplied.
 */
export async function authoriseGroup(
  form: FormData,
  groupId: string,
  permission: PermissionKey,
): Promise<{ readonly ok: true; readonly token: string } | ActionFailure> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const allowed = await requireGroupPermission(groupId, permission);
  if (!allowed.ok) {
    if (allowed.reason === 'unauthenticated') {
      return failure('Your session has ended. Sign in again.', { code: 'unauthenticated' });
    }
    if (allowed.reason === 'not_an_organizer') {
      return failure('You do not organize that group.', { code: 'forbidden' });
    }
    return failure(`You do not hold ${permission} at this group, which this action requires.`, {
      code: 'forbidden',
    });
  }

  return { ok: true, token: allowed.token };
}

/**
 * The same four checks for a **Pro Network** (P100f · `NET-1`): the permission
 * asked at the network's scope, re-read from `GET /me/networks`, for the
 * network in the URL the action was bound to.
 */
export async function authoriseNetwork(
  form: FormData,
  networkId: string,
  permission: PermissionKey,
): Promise<{ readonly ok: true; readonly token: string } | ActionFailure> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const allowed = await requireNetworkPermission(networkId, permission);
  if (!allowed.ok) {
    if (allowed.reason === 'unauthenticated') {
      return failure('Your session has ended. Sign in again.', { code: 'unauthenticated' });
    }
    if (allowed.reason === 'not_an_admin') {
      return failure('You do not administer that network.', { code: 'forbidden' });
    }
    return failure(`You do not hold ${permission} at this network, which this action requires.`, {
      code: 'forbidden',
    });
  }

  return { ok: true, token: allowed.token };
}

/**
 * P101e · the organization console's guard: same origin, the CSRF token, then
 * the permission **at the organization** re-read from `/me/organizations` —
 * the organization in the form the action was bound to, never one the page
 * assumed.
 */
export async function authoriseOrganization(
  form: FormData,
  organizationId: string,
  permission: PermissionKey,
): Promise<{ readonly ok: true; readonly token: string } | ActionFailure> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const allowed = await requireOrganizationPermission(organizationId, permission);
  if (!allowed.ok) {
    if (allowed.reason === 'unauthenticated') {
      return failure('Your session has ended. Sign in again.', { code: 'unauthenticated' });
    }
    if (allowed.reason === 'not_a_member') {
      return failure('You hold nothing at that organization.', { code: 'forbidden' });
    }
    return failure(
      `You do not hold ${permission} at this organization, which this action requires.`,
      { code: 'forbidden' },
    );
  }

  return { ok: true, token: allowed.token };
}
