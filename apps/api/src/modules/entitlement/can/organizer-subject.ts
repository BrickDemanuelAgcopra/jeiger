/**
 * What `GET /me/can?groupId=` and `?networkId=` need to give the organizer
 * console the route's answer, and what the group and network subject guards
 * read (ADR-177, TASK-217).
 *
 * ## The permission it checks, per key
 *
 * `business-subject.ts`'s rule, per subject: an organizer-audience key is
 * answered for a group or a network only when the caller holds, **at that
 * subject**, the scoped permission the key's own routes there require.
 * `plan-holder-sweep.e2e.test.ts` derives the same tables from every
 * `groups/:groupId/…` and `networks/:networkId/…` route's `@Requires()` and
 * `@RequiresPermission(…, { scopeParam })` and fails when they differ. A key
 * no such route gates is not listed, and is always the caller's own answer.
 */

import type { FeatureKey, PermissionKey } from '@jeiger/contracts';

type KeyPermissions = Readonly<Partial<Record<FeatureKey, readonly PermissionKey[]>>>;

export const GROUP_KEY_PERMISSIONS: KeyPermissions = {
  'analytics.pro': ['permission.group.analytics'],
  branding: ['permission.group.edit'],
  'group.dues': ['permission.group.dues'],
  sponsors: ['permission.group.edit'],
};

export const NETWORK_KEY_PERMISSIONS: KeyPermissions = {
  'analytics.pro': ['permission.group.analytics'],
  sponsors: ['permission.network.manage'],
};

/**
 * The two reads the guards and `GET /me/can` borrow from `modules/group`,
 * behind a token so neither `entitlement` nor the modules whose controllers
 * carry the guards (`analytics`, `rsvp`) import that one. `GroupModule`
 * provides it.
 */
export const ORGANIZER_SUBJECTS = Symbol.for('jeiger:entitlement:organizer-subjects');

export interface OrganizerSubjectsPort {
  /**
   * The group's Primary Organizer: `null` while it has none (mid-transfer, or
   * the account was erased), `undefined` for a group that does not exist.
   */
  primaryOrganizerOf(groupId: string): Promise<string | null | undefined>;
  /**
   * The network's founder, `networks.owner_user_id` (PRD §12 q917): `null` once
   * that account was erased, `undefined` for a network that does not exist.
   */
  founderOf(networkId: string): Promise<string | null | undefined>;
}
