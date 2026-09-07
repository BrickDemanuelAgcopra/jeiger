/**
 * The flag cache encoding.
 *
 * Two things it has to get right, and both are about *not* trusting what comes
 * back: an entry written by an older deployment is a wire contract between two
 * versions of this codebase, and a `state` this version's evaluator does not
 * understand must never reach its `switch`. Anything unreadable is a miss, which
 * is always safe because PostgreSQL is the truth.
 */

import { describe, expect, it } from 'vitest';

import {
  decodeFlagEntry,
  encodeFlagEntry,
  flagCacheKey,
  type FlagCacheEntry,
} from '../../../src/modules/flags/flag-cache.js';
import { FLAGS_CACHE_PREFIX } from '../../../src/modules/flags/flags.constants.js';

describe('flagCacheKey', () => {
  it('is prefixed and versioned', () => {
    expect(flagCacheKey('date_events')).toBe(`${FLAGS_CACHE_PREFIX}:date_events`);
  });
});

describe('round trip', () => {
  it('preserves a present record', () => {
    const entry: FlagCacheEntry = {
      present: true,
      record: { state: 'rollout', rolloutPct: 10, targeting: { countries: ['US'] } },
    };
    expect(decodeFlagEntry(encodeFlagEntry(entry))).toEqual(entry);
  });

  it('preserves a tombstone', () => {
    // The tombstone is what stops `/flags/evaluate` querying PostgreSQL twenty
    // times per request on a deployment whose flags are not seeded yet.
    expect(decodeFlagEntry(encodeFlagEntry({ present: false }))).toEqual({ present: false });
  });
});

describe('decodeFlagEntry', () => {
  it('treats a miss as a miss', () => {
    expect(decodeFlagEntry(null)).toBeUndefined();
  });

  it('treats unparseable JSON as a miss', () => {
    expect(decodeFlagEntry('{oh no')).toBeUndefined();
  });

  it('treats a non-object as a miss', () => {
    expect(decodeFlagEntry('"disabled"')).toBeUndefined();
    expect(decodeFlagEntry('null')).toBeUndefined();
  });

  it('treats an entry with no `present` discriminant as a miss', () => {
    expect(decodeFlagEntry('{"record":{"state":"enabled"}}')).toBeUndefined();
  });

  it('rejects a record whose state this version does not understand', () => {
    // The failure this prevents: a flag whose stored state was renamed falls
    // through the evaluator's switch and returns `undefined` rather than off.
    expect(
      decodeFlagEntry('{"present":true,"record":{"state":"on","rolloutPct":0,"targeting":{}}}'),
    ).toBeUndefined();
  });

  it('rejects a record with an out-of-range rollout', () => {
    expect(
      decodeFlagEntry(
        '{"present":true,"record":{"state":"rollout","rolloutPct":250,"targeting":{}}}',
      ),
    ).toBeUndefined();
  });

  it('rejects a record with an unknown targeting dimension', () => {
    expect(
      decodeFlagEntry(
        '{"present":true,"record":{"state":"enabled","rolloutPct":0,"targeting":{"countrys":["US"]}}}',
      ),
    ).toBeUndefined();
  });
});
