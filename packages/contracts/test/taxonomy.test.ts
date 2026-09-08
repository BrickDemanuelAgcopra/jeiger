/**
 * The taxonomy vocabulary and the per-category eligibility engine
 * (`TAX-1`..`TAX-4`).
 *
 * Four things are worth testing here and the rest is schema plumbing:
 *
 * 1. **A category payload states a kind or a parent, never both.** The rule
 *    exists so a request cannot contradict the database's `kind = parent.kind`
 *    trigger, and it is the one cross-field rule on the create schema.
 * 2. **`evaluateCategoryEligibility`'s three semantics**, each asserted in the
 *    direction it was chosen — including the two refusals, which are what stop
 *    a capability restriction from being bypassed by a request with no category.
 * 3. **A merged topic names what absorbed it, and only a merged one does.**
 *    That refinement is what makes "a stored id always resolves" checkable.
 * 4. **A filter kind has to suit the attribute type**, because the alternative
 *    is P21 discovering a `range` filter on a `multi_select` at query time.
 */

import { describe, expect, it } from 'vitest';

import {
  ATTRIBUTE_GROUP_SEED,
  AttributeWriteSchema,
  CATEGORY_ELIGIBILITY_KEYS,
  CATEGORY_KINDS,
  CategoryCreateSchema,
  CategoryFeatureEligibilityInputSchema,
  CategoryUpdateSchema,
  TopicMergeSchema,
  TopicSchema,
  buildCategoryTree,
  categoryEligibilityGoverns,
  evaluateCategoryEligibility,
  filterKindSuits,
  isCategoryEligibilityKey,
  type Category,
  type CategoryFeatureEligibility,
} from '../src/taxonomy.js';
import { FEATURE_KEYS, type FeatureKey } from '../src/feature-keys.js';

const NOW = '2026-09-08T12:00:00.000Z';

function rule(
  id: string,
  categoryId: string,
  enabled: boolean,
  featureKey: FeatureKey = 'reservations',
): CategoryFeatureEligibility {
  return { id, categoryId, featureKey, enabled, note: null, updatedBy: null, updatedAt: NOW };
}

function category(id: string, parentId: string | null, position = 0, name = id): Category {
  return {
    id,
    kind: 'business',
    parentId,
    name,
    slug: name.toLowerCase(),
    icon: null,
    imageUrl: null,
    synonyms: [],
    seo: {},
    status: 'active',
    position,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

/** Broadest first, as `evaluateCategoryEligibility` documents. */
const path = (...ids: string[]): { id: string }[] => ids.map((id) => ({ id }));

describe('categories (TAX-1)', () => {
  it('files four kinds under one hierarchy', () => {
    expect(CATEGORY_KINDS).toEqual(['business', 'group', 'event', 'product']);
  });

  it('accepts a root that states its kind and a child that states its parent', () => {
    expect(
      CategoryCreateSchema.safeParse({ kind: 'business', name: 'Food', slug: 'food' }).success,
    ).toBe(true);
    expect(
      CategoryCreateSchema.safeParse({
        parentId: '5b000000-0000-4000-8000-00000000000b',
        name: 'Cafés',
        slug: 'cafes',
      }).success,
    ).toBe(true);
  });

  it('refuses a payload that states both or neither, because one of them would lose', () => {
    expect(
      CategoryCreateSchema.safeParse({
        kind: 'business',
        parentId: '5b000000-0000-4000-8000-00000000000b',
        name: 'Cafés',
        slug: 'cafes',
      }).success,
    ).toBe(false);
    expect(CategoryCreateSchema.safeParse({ name: 'Cafés', slug: 'cafes' }).success).toBe(false);
  });

  it('will not let an update move a category between parents or kinds', () => {
    // Re-parenting silently re-files every business underneath, so it is not an
    // edit — it is a delete and a create somebody decides on.
    expect(CategoryUpdateSchema.safeParse({ parentId: null }).success).toBe(false);
    expect(CategoryUpdateSchema.safeParse({ kind: 'product' }).success).toBe(false);
    expect(CategoryUpdateSchema.safeParse({ name: 'Coffee shops' }).success).toBe(true);
  });

  it('refuses a slug that is not lower-case kebab', () => {
    expect(
      CategoryCreateSchema.safeParse({ kind: 'group', name: 'A', slug: 'Not Kebab' }).success,
    ).toBe(false);
  });

  describe('buildCategoryTree', () => {
    it('nests children under parents and orders by position then name', () => {
      const tree = buildCategoryTree([
        category('child-b', 'root', 1, 'Bakeries'),
        category('root', null, 0, 'Food'),
        category('child-a', 'root', 0, 'Cafés'),
      ]);

      expect(tree).toHaveLength(1);
      expect(tree[0]?.id).toBe('root');
      expect(tree[0]?.children.map((node) => node.id)).toEqual(['child-a', 'child-b']);
    });

    it('drops an orphan rather than promoting it to a root', () => {
      // A filtered list (one kind, active only) must not grow a fake root
      // because the row's parent was filtered out of the same response.
      const tree = buildCategoryTree([category('child', 'missing-parent')]);
      expect(tree).toEqual([]);
    });
  });
});

describe('topics (TAX-2)', () => {
  const base = {
    id: '5b000000-0000-4000-8000-00000000000b',
    name: 'Live music',
    slug: 'live-music',
    description: null,
    createdAt: NOW,
    updatedAt: NOW,
  };

  it('lets a merged topic name what absorbed it', () => {
    expect(
      TopicSchema.safeParse({
        ...base,
        status: 'merged',
        mergedIntoId: '5b000000-0000-4000-8000-00000000000c',
      }).success,
    ).toBe(true);
  });

  it('refuses a merged topic with no target, and a live topic with one', () => {
    // Both directions matter: the first would leave a reference that resolves
    // to nothing, the second a live topic that quietly redirects.
    expect(TopicSchema.safeParse({ ...base, status: 'merged', mergedIntoId: null }).success).toBe(
      false,
    );
    expect(
      TopicSchema.safeParse({
        ...base,
        status: 'active',
        mergedIntoId: '5b000000-0000-4000-8000-00000000000c',
      }).success,
    ).toBe(false);
  });

  it('takes the merge target in the body, so the URL names the row that is folded away', () => {
    expect(TopicMergeSchema.safeParse({ targetId: base.id }).success).toBe(true);
    expect(TopicMergeSchema.safeParse({ targetId: 'not-a-uuid' }).success).toBe(false);
  });
});

describe('attributes (TAX-3)', () => {
  it('seeds the eleven families the requirement names, in its order', () => {
    expect(ATTRIBUTE_GROUP_SEED.map((group) => group.key)).toEqual([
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
  });

  it('matches each attribute type to the filter kind that can execute it', () => {
    expect(filterKindSuits('boolean', 'boolean')).toBe(true);
    expect(filterKindSuits('multi_select', 'terms')).toBe(true);
    expect(filterKindSuits('single_select', 'terms')).toBe(true);
    expect(filterKindSuits('number', 'range')).toBe(true);
    // Free text is matched by the query, never by a filter clause.
    expect(filterKindSuits('text', 'terms')).toBe(false);
    expect(filterKindSuits('multi_select', 'range')).toBe(false);
  });

  it('refuses an attribute whose filter mapping does not suit its type', () => {
    const groupId = '5b000000-0000-4000-8000-00000000000b';
    const mapping = { field: 'attributes.wifi', kind: 'range', control: 'slider' };

    expect(
      AttributeWriteSchema.safeParse({
        groupId,
        key: 'wifi',
        label: 'Wi-Fi',
        type: 'boolean',
        filterMapping: mapping,
      }).success,
    ).toBe(false);

    expect(
      AttributeWriteSchema.safeParse({
        groupId,
        key: 'wifi',
        label: 'Wi-Fi',
        type: 'boolean',
        filterMapping: { field: 'attributes.wifi', kind: 'boolean', control: 'toggle' },
      }).success,
    ).toBe(true);
  });

  it('allows an attribute nobody searches on', () => {
    expect(
      AttributeWriteSchema.safeParse({
        groupId: '5b000000-0000-4000-8000-00000000000b',
        key: 'house_rules',
        label: 'House rules',
        type: 'text',
        filterMapping: null,
      }).success,
    ).toBe(true);
  });
});

describe('category feature eligibility (TAX-4, PDD §6 step 3)', () => {
  it('narrows to the five keys the requirement names, all of them catalogued', () => {
    expect(CATEGORY_ELIGIBILITY_KEYS).toEqual([
      'raq',
      'reservations',
      'portfolio',
      'receptionist',
      'venue.book',
    ]);
    for (const key of CATEGORY_ELIGIBILITY_KEYS) expect(FEATURE_KEYS).toContain(key);

    expect(isCategoryEligibilityKey('raq')).toBe(true);
    expect(isCategoryEligibilityKey('dating.superswipe')).toBe(false);
  });

  it('refuses a rule about a capability a category has no opinion on', () => {
    expect(
      CategoryFeatureEligibilityInputSchema.safeParse({
        categoryId: '5b000000-0000-4000-8000-00000000000b',
        featureKey: 'dating.superswipe',
        enabled: true,
      }).success,
    ).toBe(false);
  });

  it('is eligible when no rule names the key, so the empty table changes nothing', () => {
    expect(evaluateCategoryEligibility([], 'reservations', path('food', 'cafes'))).toEqual({
      eligible: true,
    });
    expect(
      evaluateCategoryEligibility([rule('r1', 'food', false, 'raq')], 'reservations', path('food')),
    ).toEqual({ eligible: true });
    expect(categoryEligibilityGoverns([rule('r1', 'food', false, 'raq')], 'reservations')).toBe(
      false,
    );
  });

  it('lets the most specific category on the path win', () => {
    const rules = [rule('r1', 'food', false), rule('r2', 'restaurants', true)];

    // "Not for food businesses except restaurants", off two rows.
    expect(evaluateCategoryEligibility(rules, 'reservations', path('food', 'restaurants'))).toEqual(
      {
        eligible: true,
        ruleId: 'r2',
        categoryId: 'restaurants',
      },
    );
    expect(evaluateCategoryEligibility(rules, 'reservations', path('food', 'bakeries'))).toEqual({
      eligible: false,
      ruleId: 'r1',
      categoryId: 'food',
    });
  });

  it('turns the key into an allow-list as soon as one rule enables it', () => {
    const rules = [rule('r1', 'restaurants', true)];

    expect(evaluateCategoryEligibility(rules, 'reservations', path('retail'))).toEqual({
      eligible: false,
    });
    expect(evaluateCategoryEligibility(rules, 'reservations', path('food', 'restaurants'))).toEqual(
      {
        eligible: true,
        ruleId: 'r1',
        categoryId: 'restaurants',
      },
    );
  });

  it('treats only-`false` rules as exceptions, and still refuses a caller with no category', () => {
    const rules = [rule('r1', 'retail', false)];

    expect(evaluateCategoryEligibility(rules, 'reservations', path('food'))).toEqual({
      eligible: true,
    });
    // The refusal that matters: a request whose category the server could not
    // establish is the one a restriction exists to stop.
    expect(evaluateCategoryEligibility(rules, 'reservations', path())).toEqual({ eligible: false });
  });

  it('refuses an empty path against an allow-list too', () => {
    expect(
      evaluateCategoryEligibility([rule('r1', 'restaurants', true)], 'reservations', path()),
    ).toEqual({ eligible: false });
  });
});
