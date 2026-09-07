/**
 * The cache entry encoding, on its own.
 *
 * Small, but it is the part of the cache that has to be forgiving: an entry
 * written by an older version of this code, or truncated by an eviction, must
 * read as a miss rather than as an error on a request path.
 */

import { describe, expect, it } from 'vitest';

import {
  configCacheKey,
  decodeCacheEntry,
  encodeCacheEntry,
} from '../../../src/modules/config/config-cache.js';
import { CONFIG_CACHE_PREFIX } from '../../../src/modules/config/config.constants.js';

describe('configCacheKey', () => {
  it('is versioned, so a format change strands old entries instead of needing a flush', () => {
    expect(configCacheKey('rps.best_of', 'global')).toBe(
      `${CONFIG_CACHE_PREFIX}:global:rps.best_of`,
    );
    expect(CONFIG_CACHE_PREFIX).toMatch(/:v\d+$/u);
  });

  it('separates scopes, which is what makes a write invalidate one row', () => {
    expect(configCacheKey('rps.best_of', 'region:US')).not.toBe(
      configCacheKey('rps.best_of', 'global'),
    );
  });
});

describe('cache entries', () => {
  it('round-trips every value shape the catalogue holds', () => {
    for (const value of [3, true, null, 'on_confirm', [10, 20], { brand: '#ff5a1f' }]) {
      expect(decodeCacheEntry(encodeCacheEntry({ present: true, value }))).toEqual({
        present: true,
        value,
      });
    }
  });

  it('distinguishes "no row" from "a row holding null"', () => {
    // `site.logo_url` legitimately stores `null`; a tombstone must not be
    // mistaken for it, or an override could never turn the logo off.
    expect(decodeCacheEntry(encodeCacheEntry({ present: false }))).toEqual({ present: false });
    expect(decodeCacheEntry(encodeCacheEntry({ present: true, value: null }))).toEqual({
      present: true,
      value: null,
    });
  });

  it('treats a miss, malformed JSON or an unknown shape as a miss', () => {
    for (const raw of [null, 'not json', '3', '{}', '{"present":"maybe"}']) {
      expect(decodeCacheEntry(raw), String(raw)).toBeUndefined();
    }
  });
});
