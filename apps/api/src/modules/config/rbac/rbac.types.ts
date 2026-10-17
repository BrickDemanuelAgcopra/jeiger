/**
 * The RBAC module's exported surface, and the failures it can produce.
 *
 * `RbacReader` is the port every other module depends on — the guard, the
 * identity module's principal builder, and P14's `can()` for PDD §6 step 5. It
 * is three read methods and nothing else: a module that could reach `roles`,
 * `role_permissions` or `user_roles` would eventually branch on a role name
 * inside itself, which is the same mistake as branching on a plan name
 * (CLAUDE.md, absolute prohibitions). The exported surface answers *yes or no*.
 *
 * Declaring it here rather than typing callers against `RbacService` is what
 * lets a unit test supply an eight-line fake instead of a TypeORM repository, a
 * Redis client and an audit service — the same argument every port in
 * `infra/*.types.ts` makes.
 */

import type { FeatureKey, PermissionKey, RoleGrant } from '@jeiger/contracts';

/** What a caller may ask about who somebody is. */
export interface RbacReader {
  /**
   * The role keys this account holds, at every scope.
   *
   * This is what lands on `Principal.roles`, so it is deliberately the flat
   * list: a JWT-adjacent value that has to be small, and a guard that has to
   * answer without a second lookup.
   */
  rolesOf(userId: string): Promise<readonly string[]>;

  /** The grants behind those roles, with their scope and module narrowing. */
  grantsOf(userId: string): Promise<readonly RoleGrant[]>;

  /**
   * Does this account hold this permission — platform-wide, or on one subject?
   *
   * `scopeId` is the business, group or network the caller is asking about. A
   * grant with `scope_id NULL` satisfies either question, which is how a Super
   * Admin reaches every business without a special case.
   */
  can(userId: string, permission: PermissionKey, scopeId?: string): Promise<boolean>;

  /**
   * PDD §6 step 5 — `rbac.allows(ctx.roles, key)`.
   *
   * Takes role keys rather than a user id because `can()` already has them on
   * its context, and a second lookup per gated action is a query the pipeline
   * does not need to make.
   */
  allows(roleKeys: readonly string[], featureKey: FeatureKey): boolean;
}

/** The injection token, so a consumer depends on the port and not the class. */
export const RBAC_READER = Symbol('RbacReader');

/** Why a grant or a revocation was refused. All of them reach the operator. */
export const ROLE_GRANT_DENY_REASONS = [
  /** The role key is not in the catalogue. */
  'unknown_role',
  /** An internal role is platform-wide; every other scope needs a subject. */
  'scope_required',
  /** An internal role may not name a subject. */
  'scope_not_allowed',
  /** The account already holds this role at this scope. */
  'already_granted',
  /** No such grant. */
  'not_found',
  /** A module was named that this role's scope has no section for. */
  'unknown_module',
  /** The caller does not hold `permission.role.assign`, or team management here. */
  'not_permitted',
] as const;
export type RoleGrantDenyReason = (typeof ROLE_GRANT_DENY_REASONS)[number];

export class RoleGrantRejectedError extends Error {
  constructor(
    readonly reason: RoleGrantDenyReason,
    message: string,
  ) {
    super(message);
    this.name = 'RoleGrantRejectedError';
  }
}

/**
 * The first Super Admin is granted once, by `identity:bootstrap-super-admin`
 * (prod operator ruling R2, 2026-10-17). Refused once anybody holds a role
 * that carries `permission.role.assign`: from then on the admin console grants
 * roles, audited under a person's id.
 */
export class BootstrapRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BootstrapRefusedError';
  }
}
