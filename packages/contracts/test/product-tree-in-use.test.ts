/**
 * The product tree a visitor is shown — TASK-273 (`HOME-1`, `TAX-1`).
 *
 * The tree mirrors Yelp's list, so the header, the chips and the home sections
 * draw only the kinds with something in them; the featured roots keep their
 * menus; and when nothing says what is in use, every root stays with no kinds,
 * so a root's page is one filtered feed rather than a read per kind.
 */

import { describe, expect, it } from 'vitest';

import {
  MasonryCategoriesSchema,
  categorySectionsOf,
  productTreeInUse,
  type CategoryRoot,
} from '../src/index.js';

const leaf = (id: string): { id: string; slug: string; name: string } => ({
  id,
  slug: id,
  name: id,
});

const TREE: CategoryRoot[] = [
  { ...leaf('events-venues'), children: [leaf('function-rooms'), leaf('rooftops')] },
  { ...leaf('sports-recreation'), children: [leaf('bowling-alleys'), leaf('yoga'), leaf('golf')] },
  { ...leaf('restaurants'), children: [leaf('sushi'), leaf('tacos')] },
  { ...leaf('bicycles'), children: [] },
  { ...leaf('pets'), children: [leaf('groomers')] },
];

const shape = (tree: readonly CategoryRoot[]): string[] =>
  tree.map((root) => `${root.slug}:${root.children.map((child) => child.slug).join(',')}`);

describe('productTreeInUse', () => {
  it('keeps the kinds in use, and a root only with one of them or itself in use', () => {
    const tree = productTreeInUse(TREE, new Set(['bowling-alleys', 'golf', 'sushi', 'bicycles']));
    expect(shape(tree)).toEqual([
      'events-venues:',
      'sports-recreation:bowling-alleys,golf',
      'restaurants:sushi',
      'bicycles:',
    ]);
  });

  it('keeps the featured roots with nothing in them', () => {
    expect(shape(productTreeInUse(TREE, new Set()))).toEqual([
      'events-venues:',
      'sports-recreation:',
    ]);
  });

  it('keeps every root and no kind when what is in use is unknown', () => {
    const tree = productTreeInUse(TREE, null);
    expect(shape(tree)).toEqual([
      'events-venues:',
      'sports-recreation:',
      'restaurants:',
      'bicycles:',
      'pets:',
    ]);
    // A root page is then the one feed: no section per kind.
    const restaurants = tree.find((root) => root.slug === 'restaurants');
    expect(restaurants).toBeDefined();
    if (restaurants !== undefined) {
      expect(categorySectionsOf(tree, { root: restaurants, child: null })).toEqual([]);
    }
  });

  it('leaves the tree it was given alone', () => {
    productTreeInUse(TREE, new Set(['sushi']));
    expect(TREE[2]?.children).toHaveLength(2);
  });
});

describe('MasonryCategoriesSchema', () => {
  it('reads the route’s answer and refuses anything else', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(MasonryCategoriesSchema.parse({ categoryIds: [id] })).toEqual({ categoryIds: [id] });
    expect(MasonryCategoriesSchema.safeParse({ categoryIds: ['x'] }).success).toBe(false);
    expect(MasonryCategoriesSchema.safeParse({ categoryIds: [], extra: 1 }).success).toBe(false);
  });
});
