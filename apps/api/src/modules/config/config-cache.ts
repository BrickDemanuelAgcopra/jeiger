/**
 * The `config` read cache: how an entry is named and what it holds.
 *
 * Pure functions, no Redis, so the encoding is unit-testable on its own and
 * `ConfigStore` is left with the resolution logic.
 *
 * **The cache is keyed by (key, scope), not by (key, context).** Caching the
 * *resolved* value would be one entry per caller shape, and a write would then
 * have to work out which of them it invalidated — a guess that is wrong the
 * first time somebody adds a scope. Keyed by row, an invalidation is exactly
 * one `DEL` of the row that changed, and a read is one `MGET` of at most four
 * keys. That is also why the cache lives in Redis rather than in the process:
 * with several replicas, an in-memory copy would need a broadcast to invalidate
 * and would serve stale rules until it arrived.
 *
 * **Absence is cached too.** Most keys have no override at any scope, so
 * without a tombstone every read of `rps.best_of` for a user in a region would
 * query PostgreSQL for the three rows that do not exist. `{"present":false}`
 * turns that into a cache hit.
 */

import { CONFIG_CACHE_PREFIX } from './config.constants.js';

/** What one cache entry holds: a row's value, or the fact that it has none. */
export type ConfigCacheEntry = { present: true; value: unknown } | { present: false };

export function configCacheKey(key: string, scope: string): string {
  return `${CONFIG_CACHE_PREFIX}:${scope}:${key}`;
}

export function encodeCacheEntry(entry: ConfigCacheEntry): string {
  return JSON.stringify(entry);
}

/**
 * Decode an entry, or `undefined` for a cache miss *or* an unreadable entry.
 *
 * A corrupt or stale-format entry is treated as a miss rather than an error:
 * the database is the truth and re-reading it is always correct, so there is
 * nothing to gain by failing the request.
 */
export function decodeCacheEntry(raw: string | null): ConfigCacheEntry | undefined {
  if (raw === null) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const entry = parsed as { present?: unknown; value?: unknown };

  if (entry.present === false) return { present: false };
  if (entry.present === true) return { present: true, value: entry.value };
  return undefined;
}
