/**
 * What this account may do at one listing.
 *
 * Pure, and importable from a Client Component — which is why it is here rather
 * than in `lib/server/`. `apps/admin`'s `operator.ts` plays the same role for
 * an internal operator; the difference is the one thing this file exists for:
 * **scope**. An admin's permissions are platform-wide, a business member's are
 * per listing, and a screen that confused the two would draw a chain's
 * head-office controls at a branch.
 */

import type { MyBusiness, PermissionKey } from '@jeiger/contracts';

export type Membership = MyBusiness;

/**
 * Does this membership hold a permission **at this listing**?
 *
 * `MyBusiness.permissions` is already resolved at the business, so this is a
 * lookup rather than a decision. It is still a function rather than an inline
 * `.includes`, because every call site naming the same helper is what makes
 * "does anything branch on a role?" answerable with one grep.
 *
 * Presentation only. `RolesGuard` re-asks `RbacService.can(userId, permission,
 * businessId)` on every API call, and a Server Action re-reads the membership
 * before it writes — so a client that edited its own JavaScript to un-hide a
 * control reaches a 403.
 */
export function can(
  membership: Membership | undefined,
  permission: PermissionKey,
): boolean {
  if (membership === undefined) return false;
  return membership.permissions.includes(permission);
}

/** Find one listing among the caller's memberships. */
export function membershipOf(
  memberships: readonly Membership[],
  businessId: string,
): Membership | undefined {
  return memberships.find((entry) => entry.id === businessId);
}

/**
 * A one-line description of where a listing is, for the switcher.
 *
 * Locality then region, both optional — a listing whose address nobody has
 * filled in yet is a normal state, and rendering "undefined, undefined" for it
 * is the kind of detail that makes a product feel unfinished.
 */
export function placeLabel(membership: Membership): string {
  return [membership.locality, membership.region].filter((part) => part !== null).join(', ');
}

/**
 * The badges a listing has earned, as keys a screen can translate.
 *
 * Derived from the timestamps rather than stored, so a badge cannot be out of
 * date with the fact that earns it.
 */
export function badgeKeysOf(membership: Membership): readonly string[] {
  const keys: string[] = [];
  if (membership.claimedAt !== null) keys.push('claimed');
  if (membership.verifiedAt !== null) keys.push('verified');
  if (membership.licenseVerifiedAt !== null) keys.push('licensed');
  if (membership.venueCapable) keys.push('venue');
  return keys;
}
