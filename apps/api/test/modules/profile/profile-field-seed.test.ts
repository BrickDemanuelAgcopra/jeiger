/**
 * The rows `insertProfileFieldDefaults` actually writes — **the P16 acceptance
 * criterion "field catalog seed test asserts limits (2/3/3/10)"** (`PROF-3`).
 *
 * `packages/contracts/test/profile-fields.test.ts` asserts the catalogue; this
 * asserts the *seeder*, against the statement it sends. The two are not the
 * same test and the difference is the point: a catalogue with the right limits
 * and a seeder that dropped the `max_selections` column would pass the first
 * and produce a database where prompts are uncapped.
 *
 * The statement is executed against a real PostgreSQL in
 * `test/integration/taxonomy.integration.test.ts`, which is where "does this
 * SQL run" is answered. What is here is "does it carry the right values", which
 * needs no database and runs on every `pnpm test`.
 */

import { describe, expect, it } from 'vitest';
import { PREMIUM_FILTER_FIELD_KEYS, PROFILE_FIELDS } from '@jeiger/contracts';

import {
  PROFILE_FIELD_SEED_COUNT,
  insertProfileFieldDefaults,
} from '../../../src/modules/profile/seed/profile-field-defaults.js';
import {
  ATTRIBUTE_GROUP_COUNT,
  insertAttributeGroupDefaults,
} from '../../../src/modules/taxonomy/seed/attribute-group-defaults.js';

/** Records the one statement each seeder sends and its bound parameters. */
class RecordingExecutor {
  sql = '';
  parameters: unknown[] = [];

  async query(sql: string, parameters: unknown[] = []): Promise<unknown> {
    this.sql = sql;
    this.parameters = parameters;
    return [];
  }
}

/** The seeder's parameters, as columns keyed by the field they belong to. */
function seededColumns(executor: RecordingExecutor): {
  keys: string[];
  column(index: number): unknown[];
  valueFor(key: string, index: number): unknown;
} {
  const columns = executor.parameters as unknown[][];
  const keys = columns[0] as string[];

  return {
    keys,
    column: (index: number) => columns[index] as unknown[],
    valueFor: (key: string, index: number) => (columns[index] as unknown[])[keys.indexOf(key)],
  };
}

describe('the profile field seed', () => {
  it('writes the four limits PROF-2 states: intentions 2, prompts 3, Opening Moves 3, Spotify 10', async () => {
    // The acceptance criterion, asserted on the values the INSERT binds rather
    // than on the catalogue it was built from.
    const executor = new RecordingExecutor();
    await insertProfileFieldDefaults(executor);

    const seeded = seededColumns(executor);
    // `max_selections` is the tenth bound array — see the seeder's `unnest`.
    const MAX_SELECTIONS = 9;

    expect(seeded.valueFor('intentions', MAX_SELECTIONS)).toBe(2);
    expect(seeded.valueFor('prompts', MAX_SELECTIONS)).toBe(3);
    expect(seeded.valueFor('opening_moves', MAX_SELECTIONS)).toBe(3);
    expect(seeded.valueFor('spotify_artists', MAX_SELECTIONS)).toBe(10);
  });

  it('writes every catalogued field exactly once, in catalogue order', async () => {
    const executor = new RecordingExecutor();
    await insertProfileFieldDefaults(executor);

    const seeded = seededColumns(executor);
    expect(seeded.keys).toEqual(PROFILE_FIELDS.map((entry) => entry.key));
    expect(seeded.keys).toHaveLength(PROFILE_FIELD_SEED_COUNT);
    expect(new Set(seeded.keys).size).toBe(PROFILE_FIELD_SEED_COUNT);
    // Position is catalogue order, so the field manager reads like §2.
    expect(seeded.column(13)).toEqual(PROFILE_FIELDS.map((_entry, index) => index));
  });

  it('serialises the two jsonb columns as text, and writes the one region rule', async () => {
    const executor = new RecordingExecutor();
    await insertProfileFieldDefaults(executor);

    const seeded = seededColumns(executor);
    const OPTIONS = 11;
    const REGION_RULES = 12;

    expect(JSON.parse(String(seeded.valueFor('interests', OPTIONS)))).toEqual({
      source: 'catalog',
      catalog: 'interests',
    });
    expect(JSON.parse(String(seeded.valueFor('birthdate', OPTIONS)))).toEqual({ source: 'none' });

    // Every inline field arrives with no options: no document writes one.
    expect(JSON.parse(String(seeded.valueFor('gender', OPTIONS)))).toEqual({
      source: 'inline',
      options: [],
    });

    expect(JSON.parse(String(seeded.valueFor('opening_moves', REGION_RULES)))).toEqual({
      hiddenIn: [],
      visibleOnlyIn: [],
      requiredIn: ['CA'],
    });
    expect(JSON.parse(String(seeded.valueFor('gender', REGION_RULES)))).toEqual({
      hiddenIn: [],
      visibleOnlyIn: [],
      requiredIn: [],
    });
  });

  it('leaves an administrator’s row alone on a re-run', async () => {
    // `DO NOTHING`, not an upsert: a seeder that restored the catalogue's blanks
    // on every deploy would wipe an option list on the next rolling update.
    const executor = new RecordingExecutor();
    await insertProfileFieldDefaults(executor);

    expect(executor.sql).toContain('ON CONFLICT (key) DO NOTHING');
    expect(executor.sql).not.toContain('DO UPDATE');
  });

  it('requires exactly one field and prices none of them', async () => {
    const executor = new RecordingExecutor();
    await insertProfileFieldDefaults(executor);

    const seeded = seededColumns(executor);
    const REQUIRED = 4;
    const PREMIUM = 6;

    expect(seeded.column(REQUIRED).filter(Boolean)).toEqual([true]);
    expect(seeded.valueFor('birthdate', REQUIRED)).toBe(true);
    // P65: the nine fields feature map §15 prices are the one premium set a
    // document states (`PREMIUM_FILTER_FIELD_KEYS`); everything else ships off.
    expect(seeded.column(PREMIUM).filter(Boolean)).toHaveLength(PREMIUM_FILTER_FIELD_KEYS.length);
    for (const key of PREMIUM_FILTER_FIELD_KEYS) {
      expect(seeded.valueFor(key, PREMIUM), key).toBe(true);
    }
    expect(seeded.valueFor('ethnicity', PREMIUM)).toBe(false);
  });
});

describe('the attribute group seed', () => {
  it('writes the eleven families TAX-3 names, in its order', async () => {
    const executor = new RecordingExecutor();
    await insertAttributeGroupDefaults(executor);

    const [keys, labels, positions] = executor.parameters as [string[], string[], number[]];

    expect(keys).toEqual([
      'amenities',
      'services',
      'payment_methods',
      'accessibility',
      'parking',
      'wifi',
      'pets',
      'tipping',
      'ambience',
      'dietary',
      'price_level',
    ]);
    expect(keys).toHaveLength(ATTRIBUTE_GROUP_COUNT);
    expect(labels).toHaveLength(ATTRIBUTE_GROUP_COUNT);
    expect(positions).toEqual(keys.map((_key, index) => index));
    expect(executor.sql).toContain('ON CONFLICT (key) DO NOTHING');
  });

  it('writes no attributes and no options, because no document names one', async () => {
    const executor = new RecordingExecutor();
    await insertAttributeGroupDefaults(executor);

    expect(executor.sql).toContain('INSERT INTO attribute_groups');
    expect(executor.sql).not.toContain('INSERT INTO attributes');
    expect(executor.sql).not.toContain('INSERT INTO attribute_options');
  });
});
