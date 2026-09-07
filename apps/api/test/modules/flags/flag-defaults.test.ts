/**
 * The seeder (P08: "Seed flags **off**").
 *
 * The assertion that carries weight is the second one: `ON CONFLICT DO NOTHING`,
 * not an upsert. A seeder that restored defaults would switch off a feature the
 * business had just released, on the next rolling update, silently — and it
 * would do it in a migration, where nobody is watching.
 *
 * The statement itself is executed against a real PostgreSQL in
 * `test/integration/flags.integration.test.ts`; here it is only inspected, which
 * is what makes "is it an upsert" checkable without a container.
 */

import { FLAG_KEYS } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  flagDefaultRows,
  insertFlagDefaults,
} from '../../../src/modules/flags/seed/flag-defaults.js';

/** Records the statement instead of running it. */
function recorder(): {
  query(sql: string, parameters?: unknown[]): Promise<unknown>;
  calls: { sql: string; parameters?: unknown[] }[];
} {
  const calls: { sql: string; parameters?: unknown[] }[] = [];
  return {
    calls,
    query: async (sql: string, parameters?: unknown[]) => {
      calls.push({ sql, parameters });
      return [];
    },
  };
}

describe('flagDefaultRows', () => {
  it('covers every catalogued flag', () => {
    expect(
      flagDefaultRows()
        .map((row) => row.key)
        .toSorted(),
    ).toEqual(FLAG_KEYS.map((definition) => definition.key).toSorted());
  });

  it('seeds every one of them off, untargeted', () => {
    // PDD §19 step 1 depends on this literally: Phase 1 ships with
    // `date_events`, `rps_challenge` and `gift_this` disabled.
    for (const row of flagDefaultRows()) {
      expect(row, row.key).toMatchObject({ state: 'disabled', rolloutPct: 0, targeting: {} });
    }
  });
});

describe('insertFlagDefaults', () => {
  it('issues one statement rather than one per flag', async () => {
    // Twenty round-trips inside a migration's transaction is twenty chances for
    // a pre-deploy job to time out on a slow link.
    const executor = recorder();
    await insertFlagDefaults(executor);

    expect(executor.calls).toHaveLength(1);
  });

  it('leaves an existing row alone', async () => {
    const executor = recorder();
    await insertFlagDefaults(executor);

    expect(executor.calls[0]?.sql).toContain('ON CONFLICT (key) DO NOTHING');
    expect(executor.calls[0]?.sql).not.toContain('DO UPDATE');
  });

  it('passes the values as parallel arrays, JSON serialised', async () => {
    const executor = recorder();
    await insertFlagDefaults(executor);

    const parameters = executor.calls[0]?.parameters;
    expect(parameters).toBeDefined();
    const [keys, states, percentages, targeting] = parameters as [
      string[],
      string[],
      number[],
      string[],
    ];
    expect(keys).toHaveLength(FLAG_KEYS.length);
    expect(new Set(states)).toEqual(new Set(['disabled']));
    expect(new Set(percentages)).toEqual(new Set([0]));
    // `text[]` of JSON documents: the one shape that survives `pg`'s type
    // inference for every value a rule can hold.
    expect(new Set(targeting)).toEqual(new Set(['{}']));
  });
});
