/**
 * The data `insertYelpAttributeDefaults` writes — TASK-291 (`TAX-3`, `BIZ-2`,
 * PRD §12 q1499).
 *
 * Held without a database: every key passes the `attributes_key_check` and
 * `attribute_options_key_check` pattern and is unique where the table says it
 * must be, every type and family is catalogued, the four keys the action row
 * reads exist as booleans, every category named is a slug of the Yelp tree in
 * the business kind's roots, and every filter mapping parses and suits its type.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import {
  ATTRIBUTE_GROUP_SEED,
  ATTRIBUTE_TYPES,
  AttributeWriteSchema,
  BUSINESS_ACTION_DEFINITIONS,
  TaxonomyKeySchema,
} from '@jeiger/contracts';

import { YELP_CATEGORY_TREE } from '../../../src/migrations/1789017500000-YelpCategoryTree.js';
import {
  YELP_ATTRIBUTE_SEED,
  serviceOptionKey,
  servicesAttributeKey,
} from '../../../src/modules/taxonomy/seed/yelp-attribute-defaults.js';

/** `attributes_key_check` and `attribute_options_key_check`. */
const KEY_PATTERN = /^[a-z0-9][a-z0-9_]*$/u;

const RESEARCH = readFileSync(
  fileURLToPath(new URL('../../../../../docs/research/yelp-attributes.md', import.meta.url)),
  'utf8',
);

describe('YELP_ATTRIBUTE_SEED', () => {
  it('has unique attribute keys, each one the table accepts', () => {
    const keys = YELP_ATTRIBUTE_SEED.map((attribute) => attribute.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) {
      expect(key).toMatch(KEY_PATTERN);
      expect(TaxonomyKeySchema.safeParse(key).success, key).toBe(true);
    }
  });

  it('uses catalogued types and families only', () => {
    const groups = new Set<string>(ATTRIBUTE_GROUP_SEED.map((group) => group.key));
    for (const attribute of YELP_ATTRIBUTE_SEED) {
      expect(ATTRIBUTE_TYPES, attribute.key).toContain(attribute.type);
      expect(groups.has(attribute.group), attribute.key).toBe(true);
      expect(attribute.label.trim().length, attribute.key).toBeGreaterThan(0);
      expect(attribute.label.length, attribute.key).toBeLessThanOrEqual(120);
    }
  });

  it('gives a select options, unique per attribute, and nothing else options', () => {
    for (const attribute of YELP_ATTRIBUTE_SEED) {
      const options = attribute.options ?? [];
      if (attribute.type === 'single_select' || attribute.type === 'multi_select') {
        expect(options.length, attribute.key).toBeGreaterThan(0);
      } else {
        expect(options, attribute.key).toEqual([]);
      }
      const keys = options.map(([key]) => key);
      expect(new Set(keys).size, attribute.key).toBe(keys.length);
      for (const [key, label] of options) {
        expect(key, `${attribute.key}.${key}`).toMatch(KEY_PATTERN);
        expect(key.length).toBeLessThanOrEqual(80);
        expect(label.trim().length).toBeGreaterThan(0);
        expect(label.length).toBeLessThanOrEqual(120);
      }
    }
  });

  it('leaves the dietary family, the menu dish marks (q885), alone', () => {
    // Business-level answers like "Vegan options" are not marks one dish carries.
    expect(YELP_ATTRIBUTE_SEED.filter((attribute) => attribute.group === 'dietary')).toEqual([]);
  });

  it('seeds the four keys the action row reads, as booleans', () => {
    const attributeKeys = Object.values(BUSINESS_ACTION_DEFINITIONS).flatMap((definition) =>
      definition.requires.kind === 'attribute' ? [definition.requires.attributeKey] : [],
    );
    expect(attributeKeys.toSorted()).toEqual(['appointments', 'raq', 'reservations', 'waitlist']);

    for (const key of attributeKeys) {
      const seeded = YELP_ATTRIBUTE_SEED.find((attribute) => attribute.key === key);
      expect(seeded?.type, key).toBe('boolean');
      expect(seeded?.categories.length, key).toBeGreaterThan(0);
    }
  });

  it('names only categories of the Yelp tree', () => {
    const roots = new Map(
      YELP_CATEGORY_TREE.map((root) => [root.slug, new Set(root.kinds.map(([slug]) => slug))]),
    );
    for (const attribute of YELP_ATTRIBUTE_SEED) {
      expect(attribute.categories.length, attribute.key).toBeGreaterThan(0);
      for (const category of attribute.categories) {
        const [root = '', leaf] = category.split('/');
        expect(roots.has(root), `${attribute.key}: ${category}`).toBe(true);
        if (leaf !== undefined) {
          expect(roots.get(root)?.has(leaf), `${attribute.key}: ${category}`).toBe(true);
        }
      }
    }
  });

  it('maps filters that parse and suit the attribute type', () => {
    const mapped = YELP_ATTRIBUTE_SEED.filter((attribute) => attribute.filter !== undefined);
    expect(mapped.map((attribute) => attribute.key)).toEqual(
      expect.arrayContaining([
        'reservations',
        'waitlist',
        'raq',
        'delivery',
        'takeout',
        'wheelchair_accessible',
        'outdoor_seating',
        'happy_hour_specials',
        'dogs_allowed',
        'wifi',
        'parking',
      ]),
    );
    for (const attribute of mapped) {
      const parsed = AttributeWriteSchema.safeParse({
        groupId: '00000000-0000-4000-8000-000000000001',
        key: attribute.key,
        label: attribute.label,
        type: attribute.type,
        filterMapping: { field: attribute.key, ...attribute.filter },
      });
      expect(parsed.success, attribute.key).toBe(true);
    }
  });

  it('keys each service list by its leaf, and each service by its label', () => {
    expect(servicesAttributeKey('beauty-spas/barbers')).toBe('services_barbers');
    expect(servicesAttributeKey('local-services/pest-control')).toBe('services_pest_control');
    expect(serviceOptionKey('Patio, porch, or terrace')).toBe('patio_porch_or_terrace');
    expect(serviceOptionKey("Passed hors d'oeuvres")).toBe('passed_hors_d_oeuvres');

    const barbers = YELP_ATTRIBUTE_SEED.find((attribute) => attribute.key === 'services_barbers');
    expect(barbers?.categories).toEqual(['beauty-spas/barbers']);
    expect(barbers?.options?.map(([, label]) => label)).toContain('Beard trim only');
  });

  it('traces every seeded key, label and option label to the research document', () => {
    for (const attribute of YELP_ATTRIBUTE_SEED) {
      expect(RESEARCH, attribute.key).toContain(`\`${attribute.key}\``);
      expect(RESEARCH, attribute.key).toContain(attribute.label);
      for (const [, label] of attribute.options ?? []) {
        expect(RESEARCH, `${attribute.key}: ${label}`).toContain(label);
      }
    }
  });
});
