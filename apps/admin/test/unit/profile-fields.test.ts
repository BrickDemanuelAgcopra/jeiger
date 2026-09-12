/**
 * Grouping the profile field catalogue (`PROF-3`, `TAX-2`).
 *
 * Two helpers, and both exist to answer a question an operator actually asks.
 * `bySection` answers "why is this field above that one" by grouping the way a
 * profile form groups. `catalogConsumers` answers the one that matters more:
 * emptying a content catalogue can make a field that is *mandatory* somewhere
 * unanswerable there, and the warning has to be derived from the fields rather
 * than hard-coded — otherwise a field re-pointed at another catalogue leaves
 * its warning behind.
 */

import { describe, expect, it } from 'vitest';
import type { ProfileField } from '@jeiger/contracts';

import { bySection, catalogConsumers } from '../../src/lib/profile-fields';

function field(overrides: Partial<ProfileField> & Pick<ProfileField, 'key'>): ProfileField {
  return {
    id: `id-${overrides.key}`,
    type: 'text',
    label: overrides.key,
    section: 'Basics',
    required: false,
    filterable: false,
    premium: false,
    recSignal: false,
    sensitive: false,
    visibilityDefault: 'public',
    maxSelections: null,
    unit: null,
    options: { source: 'none' },
    regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: [] },
    position: 0,
    status: 'active',
    createdAt: '2026-09-11T00:00:00.000Z',
    updatedAt: '2026-09-11T00:00:00.000Z',
    ...overrides,
  } as ProfileField;
}

describe('bySection', () => {
  it('groups by section and orders by position within each', () => {
    const grouped = bySection([
      field({ key: 'c', section: 'Lifestyle', position: 3 }),
      field({ key: 'a', section: 'Basics', position: 2 }),
      field({ key: 'b', section: 'Basics', position: 1 }),
    ]);

    expect([...grouped.keys()]).toEqual(['Basics', 'Lifestyle']);
    expect(grouped.get('Basics')?.map((entry) => entry.key)).toEqual(['b', 'a']);
  });

  it('orders the sections by the position of their first field', () => {
    // A Map keeps insertion order, and insertion follows the sorted list — so
    // the section holding position 0 comes first, which is the order a profile
    // form renders them in.
    const grouped = bySection([
      field({ key: 'late', section: 'Prompts', position: 9 }),
      field({ key: 'early', section: 'Basics', position: 0 }),
    ]);

    expect([...grouped.keys()]).toEqual(['Basics', 'Prompts']);
  });

  it('does not mutate what it was given', () => {
    // It sorts, and a sort in place would reorder the caller's array — which on
    // a Server Component's fetched data is a bug that only shows up when two
    // panels read the same list.
    const fields = [field({ key: 'b', position: 2 }), field({ key: 'a', position: 1 })];
    bySection(fields);

    expect(fields.map((entry) => entry.key)).toEqual(['b', 'a']);
  });

  it('answers an empty map for an empty catalogue', () => {
    expect([...bySection([]).keys()]).toEqual([]);
  });
});

describe('catalogConsumers', () => {
  it('maps a catalogue to the fields that draw their options from it', () => {
    const consumers = catalogConsumers([
      field({ key: 'interests', options: { source: 'catalog', catalog: 'interests' } }),
      field({ key: 'moves', options: { source: 'catalog', catalog: 'opening_moves' } }),
      field({ key: 'more_moves', options: { source: 'catalog', catalog: 'opening_moves' } }),
    ]);

    expect(consumers.get('opening_moves')?.map((entry) => entry.key)).toEqual([
      'moves',
      'more_moves',
    ]);
    expect(consumers.get('interests')).toHaveLength(1);
  });

  it('ignores a field with inline options, which no catalogue feeds', () => {
    const consumers = catalogConsumers([
      field({
        key: 'inline',
        options: { source: 'inline', options: [{ key: 'a', label: 'A', position: 0 }] },
      }),
      field({ key: 'none', options: { source: 'none' } }),
    ]);

    expect([...consumers.keys()]).toEqual([]);
  });

  it('is derived, so a field re-pointed at another catalogue moves its warning', () => {
    /*
     * The whole reason this is computed rather than written down: the screen
     * warns that emptying `opening_moves` breaks a field that is mandatory in
     * Canada, and that warning has to follow the field.
     */
    const before = catalogConsumers([
      field({
        key: 'moves',
        options: { source: 'catalog', catalog: 'opening_moves' },
        regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: ['CA'] },
      }),
    ]);
    const after = catalogConsumers([
      field({
        key: 'moves',
        options: { source: 'catalog', catalog: 'prompts' },
        regionRules: { hiddenIn: [], visibleOnlyIn: [], requiredIn: ['CA'] },
      }),
    ]);

    expect(before.get('opening_moves')?.[0]?.regionRules.requiredIn).toEqual(['CA']);
    expect(after.get('opening_moves')).toBeUndefined();
    expect(after.get('prompts')?.[0]?.regionRules.requiredIn).toEqual(['CA']);
  });
});
