/**
 * Where the catalogue in `@jeiger/contracts` meets `apps/api`.
 *
 * Two things can only be checked from this side:
 *
 *  1. **`throttle.buckets` must not drift from `THROTTLE_BUCKETS`.** Feature
 *     map §38 lists throttling as a central setting and TASK-004 made the
 *     buckets reviewed constants; ADR-014 keeps both by seeding the config key
 *     from the constants and treating the code value as a floor. That leaves
 *     the numbers written twice, in two packages that cannot import each other
 *     — so this assertion is the thing holding them together.
 *  2. **The seed produces exactly the catalogue's defaults**, one row per key,
 *     all at `global`, with nothing invented for the keys that deliberately
 *     have none.
 */

import {
  CONFIG_KEYS,
  CONFIG_KEYS_WITHOUT_DEFAULT,
  CONFIG_SCOPE_GLOBAL,
  configKey,
  parseConfigValue,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { THROTTLE_BUCKETS } from '../../../src/security/throttle-buckets.js';
import {
  configDefaultRows,
  insertConfigDefaults,
} from '../../../src/modules/config/seed/config-defaults.js';

describe('throttle.buckets', () => {
  it('matches THROTTLE_BUCKETS exactly', () => {
    const fromConstants = Object.fromEntries(
      Object.entries(THROTTLE_BUCKETS).map(([name, bucket]) => [
        name,
        { limit: bucket.limit, ttl_ms: bucket.ttl },
      ]),
    );

    expect(configKey('throttle.buckets')?.default).toEqual(fromConstants);
  });

  it('names every bucket the code registers, and no others', () => {
    const catalogued = Object.keys(
      (configKey('throttle.buckets')?.default ?? {}) as Record<string, unknown>,
    );
    expect(catalogued.toSorted()).toEqual(Object.keys(THROTTLE_BUCKETS).toSorted());
  });
});

describe('configDefaultRows', () => {
  it('emits one global row per catalogued key that has a default', () => {
    const rows = configDefaultRows();

    expect(rows).toHaveLength(CONFIG_KEYS.length - CONFIG_KEYS_WITHOUT_DEFAULT.length);
    expect(rows.every((row) => row.scope === CONFIG_SCOPE_GLOBAL)).toBe(true);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it('seeds nothing for a key the documents give no value for', () => {
    const seeded = new Set(configDefaultRows().map((row) => row.key));
    for (const key of CONFIG_KEYS_WITHOUT_DEFAULT) {
      // A placeholder here would be exactly the guess the catalogue refuses to
      // make — a tax rate or a ranking weight shipped as behaviour.
      expect(seeded.has(key), `${key} must not be seeded`).toBe(false);
    }
  });

  it('seeds only values their own schema accepts', () => {
    for (const row of configDefaultRows()) {
      expect(parseConfigValue(row.key, row.value).success, row.key).toBe(true);
    }
  });

  it('covers every PDD §21 key, which later prompts read without seeding anything', () => {
    const seeded = new Set(configDefaultRows().map((row) => row.key));
    for (const key of [
      'rps.best_of',
      'rps.cycle_minutes',
      'event.max_participants',
      'event.counter_proposal_max_rounds',
      'event.invite_expiry_hours',
      'costshare.pct_steps',
      'gift.expiry_days',
      'masonry_featured_ratio',
    ]) {
      expect(seeded.has(key), key).toBe(true);
    }
  });
});

describe('insertConfigDefaults', () => {
  it('inserts every row in one parameterised statement that never overwrites', async () => {
    const executed: { sql: string; parameters: unknown[] }[] = [];
    await insertConfigDefaults({
      query: async (sql: string, parameters: unknown[]) => {
        executed.push({ sql, parameters });
        return [];
      },
    });

    expect(executed).toHaveLength(1);
    const statement = executed[0];
    if (statement === undefined) expect.unreachable('one statement should have been executed');
    // `DO NOTHING`, not an upsert: a seeder that "restores defaults" on every
    // deploy would silently revert an administrator's decision.
    expect(statement.sql).toContain('ON CONFLICT (key, scope) DO NOTHING');
    // Parameterised arrays, never interpolated SQL.
    const [keys, scopes, values] = statement.parameters as [string[], string[], string[]];
    expect(keys).toHaveLength(configDefaultRows().length);
    expect(new Set(scopes)).toEqual(new Set([CONFIG_SCOPE_GLOBAL]));
    // Serialised as JSON text, which is the one shape that survives a scalar,
    // an array and an object alike through `pg`.
    expect(values.every((value) => typeof value === 'string')).toBe(true);
    expect(JSON.parse(values[keys.indexOf('rps.best_of')] ?? '')).toBe(3);
  });
});
