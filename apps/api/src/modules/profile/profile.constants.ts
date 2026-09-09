/**
 * The names this module writes into `admin_audit`.
 *
 * In one file for the reason `taxonomy.constants.ts` and `geo.constants.ts`
 * give: an audit action typed as a literal at the call site is a string that
 * gets misspelt once and silently splits an audit trail in two.
 */

export const PROFILE_AUDIT_ACTIONS = {
  fieldUpdate: 'profile.field.update',
  badgeGrant: 'profile.badge.grant',
  badgeRevoke: 'profile.badge.revoke',
} as const;

export const PROFILE_ENTITY_TYPES = {
  profileField: 'profile_field',
  /**
   * `admin_audit.entity_id` for a badge row is the **user id**, not a
   * composite of user and badge. An operator asking "what happened to this
   * account" wants one query, and `after.badgeKey` says which badge moved.
   */
  userBadge: 'user_badge',
} as const;
