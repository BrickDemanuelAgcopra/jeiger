// @vitest-environment node
/**
 * The product category tree the header and the home page draw (TASK-249 ·
 * `HOME-1`, `TAX-1`): active product rows only, featured roots first, kinds
 * under their roots, and an address read back to the same filter.
 */

import { describe, expect, it } from 'vitest';
import type { Category } from '@jeiger/contracts';

import {
  categoryHref,
  categoryIconOf,
  featuredRoots,
  productCategoryTree,
  sectionGroupsOf,
  selectedCategory,
} from '@/lib/product-categories';

let next = 0;
function row(overrides: Partial<Category> & Pick<Category, 'slug' | 'name'>): Category {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    kind: 'product',
    parentId: null,
    icon: null,
    imageUrl: null,
    synonyms: [],
    seo: {},
    status: 'active',
    position: 0,
    createdAt: '2026-11-28T00:00:00.000Z',
    updatedAt: '2026-11-28T00:00:00.000Z',
    ...overrides,
  };
}

const food = row({ slug: 'food-drink', name: 'Food & Drink' });
const bakeries = row({ slug: 'bakeries', name: 'Bakeries', parentId: food.id });
const arts = row({ slug: 'arts-experiences', name: 'Arts & Experiences' });
const sports = row({ slug: 'sports-recreation', name: 'Sports & Courts' });
const tennis = row({ slug: 'tennis-courts', name: 'Tennis courts', parentId: sports.id });
const basketball = row({
  slug: 'basketball-courts',
  name: 'Basketball courts',
  parentId: sports.id,
});
const venues = row({ slug: 'events-venues', name: 'Venues & Spaces' });
const rooms = row({ slug: 'function-rooms', name: 'Function rooms', parentId: venues.id });
const retired = row({ slug: 'retired', name: 'Retired', status: 'disabled' });
const businessRoot = row({ slug: 'hotels-lodging', name: 'Hotels', kind: 'business' });

const ROWS = [
  food,
  bakeries,
  arts,
  sports,
  tennis,
  basketball,
  venues,
  rooms,
  retired,
  businessRoot,
];

describe('productCategoryTree', () => {
  const tree = productCategoryTree(ROWS);

  it('puts venues, then courts, first and the rest by name', () => {
    expect(tree.map((root) => root.slug)).toEqual([
      'events-venues',
      'sports-recreation',
      'arts-experiences',
      'food-drink',
    ]);
    expect(featuredRoots(tree).map((root) => root.slug)).toEqual([
      'events-venues',
      'sports-recreation',
    ]);
  });

  it('files each kind under its root, by name, and drops other kinds and inactive rows', () => {
    const courts = tree.find((root) => root.slug === 'sports-recreation');
    expect(courts?.children.map((child) => child.slug)).toEqual([
      'basketball-courts',
      'tennis-courts',
    ]);
    expect(tree.some((root) => root.slug === 'retired' || root.slug === 'hotels-lodging')).toBe(
      false,
    );
  });
});

describe('the filter address', () => {
  const tree = productCategoryTree(ROWS);
  const courts = tree.find((root) => root.slug === 'sports-recreation');

  it('names a root, or a root and one of its kinds, by slug', () => {
    if (courts === undefined) throw new Error('fixture');
    const [first] = courts.children;
    expect(categoryHref(courts)).toBe('/?category=sports-recreation');
    expect(first === undefined ? '' : categoryHref(courts, first)).toBe(
      '/?category=sports-recreation&sub=basketball-courts',
    );
  });

  it('reads back to the kind, the root, or no filter', () => {
    expect(selectedCategory(tree, 'sports-recreation', 'tennis-courts')?.categoryId).toBe(
      tennis.id,
    );
    expect(selectedCategory(tree, 'sports-recreation', undefined)?.categoryId).toBe(sports.id);
    // A kind from another root is no kind: the root alone.
    const wrongKind = selectedCategory(tree, 'sports-recreation', 'bakeries');
    expect(wrongKind?.child).toBeNull();
    expect(wrongKind?.categoryId).toBe(sports.id);
    expect(selectedCategory(tree, 'nowhere', 'tennis-courts')).toBeNull();
    expect(selectedCategory(tree, undefined, undefined)).toBeNull();
    // A repeated parameter: its first value.
    expect(selectedCategory(tree, ['events-venues', 'food-drink'], undefined)?.root.slug).toBe(
      'events-venues',
    );
  });
});

describe('the home page sections (TASK-250b)', () => {
  const tree = productCategoryTree(ROWS);
  const names = (groups: ReturnType<typeof sectionGroupsOf>) =>
    groups.map((group) => group.leaf.name);

  it('heads the whole page with every root, venues and courts first', () => {
    const groups = sectionGroupsOf(tree, null);
    expect(names(groups)).toEqual([
      'Venues & Spaces',
      'Sports & Courts',
      'Arts & Experiences',
      'Food & Drink',
    ]);
    expect(groups[1]?.href).toBe('/?category=sports-recreation');
  });

  it('heads a chosen root with its kinds, each linking to its filtered feed', () => {
    const groups = sectionGroupsOf(tree, selectedCategory(tree, 'sports-recreation', undefined));
    expect(names(groups)).toEqual(['Basketball courts', 'Tennis courts']);
    expect(groups[0]?.href).toBe('/?category=sports-recreation&sub=basketball-courts');
  });

  it('draws no sections for a chosen kind, or a root with one kind', () => {
    expect(
      sectionGroupsOf(tree, selectedCategory(tree, 'sports-recreation', 'tennis-courts')),
    ).toEqual([]);
    expect(sectionGroupsOf(tree, selectedCategory(tree, 'events-venues', undefined))).toEqual([]);
  });
});

// TASK-273b: every root the Yelp tree makes has its own icon from the kit.
describe('the root icons', () => {
  const ROOTS = [
    'sports-recreation',
    'arts-experiences',
    'automotive',
    'beauty-spas',
    'bicycles',
    'education',
    'events-venues',
    'financial-services',
    'food-drink',
    'coffee-tea',
    'health-medical',
    'home-services',
    'hotels-lodging',
    'local-flavor',
    'local-services',
    'mass-media',
    'nightlife',
    'pets',
    'professional-services',
    'public-services-government',
    'real-estate',
    'religious-organizations',
    'restaurants',
    'shopping',
    'fashion-accessories',
    'flowers-gifts',
  ];

  // `IconName` already holds every value to the kit's set at compile time.
  it('gives every root its own icon, never the grid', () => {
    for (const slug of ROOTS) expect(categoryIconOf(slug), slug).not.toBe('layout-grid');
    expect(new Set(ROOTS.map(categoryIconOf)).size).toBe(ROOTS.length);
    expect(categoryIconOf('not-a-root')).toBe('layout-grid');
  });
});
