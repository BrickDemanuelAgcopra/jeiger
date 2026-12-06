/**
 * The data `YelpCategoryTree` writes — TASK-273 (`TAX-1`, PRD §12 q1490).
 *
 * Held without a database: every slug passes `categories_slug_check`, no root
 * names a slug or a name twice (the unique index is per parent, and two kinds
 * of one name would be two identical options), the Yelp kinds JEIGER already
 * had keep JEIGER's slug, and Bowling is under the sports root.
 */

import { describe, expect, it } from 'vitest';

import { YELP_CATEGORY_TREE } from '../../../src/migrations/1789017500000-YelpCategoryTree.js';

/** `categories_slug_check` (`1789000900000-CreateTaxonomyAndCatalogs.ts`). */
const SLUG = /^[a-z0-9][a-z0-9-]*$/u;

const kindsOf = (slug: string): Map<string, string> =>
  new Map(YELP_CATEGORY_TREE.find((root) => root.slug === slug)?.kinds ?? []);

describe('YELP_CATEGORY_TREE', () => {
  it('has unique roots, and every slug is one the table accepts', () => {
    const roots = YELP_CATEGORY_TREE.map((root) => root.slug);
    expect(new Set(roots).size).toBe(roots.length);
    for (const root of YELP_CATEGORY_TREE) {
      expect(root.slug).toMatch(SLUG);
      for (const [slug, name] of root.kinds) {
        expect(slug).toMatch(SLUG);
        expect(name.trim()).not.toBe('');
      }
    }
  });

  it('names no slug and no name twice under one root', () => {
    for (const root of YELP_CATEGORY_TREE) {
      const slugs = root.kinds.map(([slug]) => slug);
      const names = root.kinds.map(([, name]) => name.toLowerCase());
      expect(new Set(slugs).size, root.slug).toBe(slugs.length);
      expect(new Set(names).size, root.slug).toBe(names.length);
    }
  });

  it('covers Yelp’s groups, merged into the roots JEIGER already had', () => {
    const roots = new Set(YELP_CATEGORY_TREE.map((root) => root.slug));
    for (const slug of [
      'sports-recreation',
      'arts-experiences',
      'events-venues',
      'food-drink',
      'coffee-tea',
      'flowers-gifts',
      'fashion-accessories',
      'hotels-lodging',
      'restaurants',
      'nightlife',
      'shopping',
      'beauty-spas',
      'health-medical',
      'home-services',
      'automotive',
      'pets',
    ]) {
      expect(roots.has(slug), slug).toBe(true);
    }
  });

  it('files Bowling as the existing Bowling Alleys kind, and the others it had under their slugs', () => {
    const sports = kindsOf('sports-recreation');
    expect(sports.get('bowling-alleys')).toBe('Bowling Alleys');
    expect(sports.get('golf-courses')).toBe('Golf Courses');
    expect(sports.get('tennis-courts')).toBe('Tennis Courts');
    expect(sports.has('bowling')).toBe(false);
    expect(sports.has('escapegames')).toBe(true);
    expect(sports.has('mini-golf')).toBe(true);
    expect(kindsOf('coffee-tea').get('coffee-shops')).toBe('Coffee shops');
    expect(kindsOf('flowers-gifts').get('florists')).toBe('Florists');
    expect(kindsOf('fashion-accessories').get('vintage-clothing')).toBe('Vintage clothing');
    expect(kindsOf('restaurants').size).toBeGreaterThan(100);
  });
});
