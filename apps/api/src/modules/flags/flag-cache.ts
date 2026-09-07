/**
 * The flag read cache: how an entry is named and what it holds.
 *
 * Pure functions, no Redis, for the same reason as `config-cache.ts` — the
 * encoding is testable on its own and `FlagsService` is left with the resolution
 * logic.
 *
 * **Keyed by flag key alone**, not by caller. Unlike `config`, a flag has one
 * row; what varies per caller is the *evaluation*, and caching that would be one
 * entry per (user, country, platform, …) shape — unbounded, and impossible to
 * invalidate precisely. So the row is cached and the evaluation is computed on
 * every read. That is a hash and a handful of array lookups, which is cheaper
 * than the Redis round-trip it would be replacing.
 *
 * **Absence is cached too.** A catalogued key with no row is the normal state
 * for a flag added by a deploy that has not been seeded yet, and
 * `/flags/evaluate` asks for every key in the catalogue on every call. Without a
 * tombstone each of those would be a PostgreSQL query per request.
 */

import { FlagRecordSchema, type FlagRecord } from '@jeiger/contracts';

import { FLAGS_CACHE_PREFIX } from './flags.constants.js';

/** What one cache entry holds: a flag's record, or the fact that it has none. */
export type FlagCacheEntry = { present: true; record: FlagRecord } | { present: false };

export function flagCacheKey(key: string): string {
  return `${FLAGS_CACHE_PREFIX}:${key}`;
}

export function encodeFlagEntry(entry: FlagCacheEntry): string {
  return JSON.stringify(entry);
}

/**
 * Decode an entry, or `undefined` for a cache miss *or* an unreadable one.
 *
 * The record is re-validated rather than trusted. A cache entry written by an
 * older deployment is a wire contract between two versions of this codebase, and
 * a `state` that version no longer understands must not reach the evaluator's
 * `switch`. A corrupt or stale-format entry is treated as a miss: PostgreSQL is
 * the truth and re-reading it is always correct.
 */
export function decodeFlagEntry(raw: string | null): FlagCacheEntry | undefined {
  if (raw === null) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const entry = parsed as { present?: unknown; record?: unknown };

  if (entry.present === false) return { present: false };
  if (entry.present !== true) return undefined;

  const record = FlagRecordSchema.safeParse(entry.record);
  return record.success ? { present: true, record: record.data } : undefined;
}
