/**
 * Operational constants for the `flags` module.
 *
 * Same line as `config.constants.ts`: everything here is either a detail with
 * no product meaning (a cache key prefix, a TTL) or something the flag system
 * needs before it can read anything. A *product* rule — what percentage a flag
 * is rolled out to, who it targets — is a `feature_flags` row, set by an
 * administrator, never a constant.
 */

/**
 * Cache key prefix, versioned.
 *
 * Bumping `v1` strands old entries to expire on their own rather than requiring
 * a flush of a Redis instance that also holds sessions and quotas.
 */
export const FLAGS_CACHE_PREFIX = 'flags:v1';

/**
 * How long a cache entry lives.
 *
 * Shorter than the config cache's five minutes, deliberately. A configuration
 * write is a considered change; a flag write is frequently an *incident*
 * response — "turn the masonry rollout back to 0" — and the tail latency of a
 * lost invalidation is the time the feature stays on for someone. A write
 * still deletes the entry outright, so this bounds a bug, not the common case.
 */
export const FLAGS_CACHE_TTL_SECONDS = 60;

/** Audit `action` verbs this module writes. */
export const FLAG_AUDIT_ACTIONS = {
  set: 'flag.set',
  delete: 'flag.delete',
} as const;

/** Audit `entity_type` for a feature-flag row; the entity id is the flag key. */
export const FLAG_AUDIT_ENTITY_TYPE = 'feature_flag';
