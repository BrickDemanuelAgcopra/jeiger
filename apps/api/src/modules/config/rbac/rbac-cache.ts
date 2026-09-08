/**
 * The role cache: how an entry is named and what it holds.
 *
 * Pure functions, no Redis, so the encoding is unit-testable on its own — the
 * same split `config-cache.ts` makes.
 *
 * **Why there is a cache at all.** `JwtAuthGuard` builds a `Principal` on every
 * authenticated request, and `Principal.roles` is part of it. Reading
 * `user_roles` from PostgreSQL on every request would add an indexed query to
 * the hot path of the whole API in order to discover, for the overwhelming
 * majority of accounts, that they hold no roles at all. One `GET` against the
 * cache Redis answers that.
 *
 * **Absence is cached too, and that is the point.** Without a tombstone every
 * consumer request — which is to say almost all of them — would miss the cache
 * and query PostgreSQL, so the cache would only help the few hundred accounts
 * that actually hold a role. `{"grants":[]}` is a real entry.
 *
 * **It is Redis rather than process memory** for the reason the config cache
 * is: with several replicas an in-process copy would need a broadcast to
 * invalidate, and a revoked role that stayed live on one pod is exactly the bug
 * an RBAC cache must not have. A grant or a revocation is one `DEL`.
 */

/** Cache key prefix, versioned so the entry format can change without a flush. */
export const RBAC_CACHE_PREFIX = 'rbac:v1';

/**
 * How long an entry lives.
 *
 * Short, and deliberately shorter than the config cache's five minutes: a role
 * is a security decision and a lost invalidation — a Redis failover between the
 * write and the `DEL` — must heal in a time an operator would accept during an
 * incident. Sixty seconds is also the ceiling PDD §6 puts on the entitlement
 * cache, and there is no argument for roles being staler than plans.
 *
 * Not a `config` key: it configures the thing that reads roles, and a
 * configuration read is itself gated by nothing, so putting it in the table
 * would be circular in exactly the way `CONFIG_CACHE_TTL_SECONDS` explains.
 */
export const RBAC_CACHE_TTL_SECONDS = 60;

/** Audit `action` verbs this module writes. */
export const RBAC_AUDIT_ACTIONS = {
  grant: 'role.grant',
  revoke: 'role.revoke',
} as const;

/** Audit `entity_type` for a role assignment. The subject is the *user*. */
export const RBAC_AUDIT_ENTITY_TYPE = 'user_role';

/** One cached grant. The wire shape of `RoleGrant`, minus its optionality. */
export interface CachedGrant {
  readonly role: string;
  readonly scopeId: string | null;
  readonly modules: string[];
}

export interface RbacCacheEntry {
  readonly grants: CachedGrant[];
}

export function rbacCacheKey(userId: string): string {
  return `${RBAC_CACHE_PREFIX}:${userId}`;
}

export function encodeRbacEntry(entry: RbacCacheEntry): string {
  return JSON.stringify(entry);
}

/**
 * Decode an entry, or `undefined` for a miss *or* an unreadable entry.
 *
 * A corrupt or stale-format entry is a miss rather than an error: the database
 * is the truth and re-reading it is always correct, so failing the request
 * would trade a cheap query for a 500. It is also validated rather than cast —
 * a cache is a boundary, and CLAUDE.md says validate every boundary. An entry
 * whose grants are not the right shape is dropped whole rather than partially
 * trusted, because a half-decoded grant is a permission set nobody chose.
 */
export function decodeRbacEntry(raw: string | null): RbacCacheEntry | undefined {
  if (raw === null) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const { grants } = parsed as { grants?: unknown };
  if (!Array.isArray(grants)) return undefined;

  const decoded: CachedGrant[] = [];
  for (const candidate of grants) {
    if (typeof candidate !== 'object' || candidate === null) return undefined;
    const { role, scopeId, modules } = candidate as {
      role?: unknown;
      scopeId?: unknown;
      modules?: unknown;
    };

    if (typeof role !== 'string' || role.length === 0) return undefined;
    if (scopeId !== null && typeof scopeId !== 'string') return undefined;
    if (!Array.isArray(modules) || modules.some((entry) => typeof entry !== 'string')) {
      return undefined;
    }

    decoded.push({ role, scopeId, modules: modules as string[] });
  }

  return { grants: decoded };
}
