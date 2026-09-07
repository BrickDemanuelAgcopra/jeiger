/**
 * Constants the `config` module needs *before* it can read configuration.
 *
 * The bootstrap problem is real and the line is drawn here: anything on this
 * page is either an operational detail with no product meaning (a cache key
 * prefix, a TTL) or something the config table itself depends on. Every product
 * rule lives in the table (CLAUDE.md, Backend).
 */

/**
 * Cache key prefix, versioned.
 *
 * The `v1` is what makes a change to the entry format safe: bumping it strands
 * the old entries to expire on their own rather than requiring a flush of a
 * Redis instance that also holds sessions and quotas.
 */
export const CONFIG_CACHE_PREFIX = 'config:v1';

/**
 * How long a cache entry lives.
 *
 * Not a product rule and not a `config` key — it configures the thing that
 * reads `config`, so putting it in the table would be circular. Its job is to
 * heal a lost invalidation (a Redis failover between the write and the `DEL`),
 * not to bound staleness in normal operation: a write deletes the entry
 * outright, so five minutes is the worst case for a bug, not the common case.
 */
export const CONFIG_CACHE_TTL_SECONDS = 300;

/** Audit `action` verbs this module writes. */
export const CONFIG_AUDIT_ACTIONS = {
  set: 'config.set',
  delete: 'config.delete',
} as const;

/** Audit `entity_type` for a configuration row. */
export const CONFIG_AUDIT_ENTITY_TYPE = 'config';
