/**
 * The taxonomy console draws at most a hundred categories (TASK-273 · `TAX-1`).
 *
 * The trees mirror Yelp's list, about 2,700 rows: with no search the most
 * recently changed lead (a category just created is on top), and a search
 * matches every word in the name, slug or a synonym, accents and case ignored.
 */

import { describe, expect, it } from 'vitest';
import type { Category } from '@jeiger/contracts';

import { CONSOLE_ROWS, categoriesShown, consoleQueryOf } from '@/lib/taxonomy-console';

let next = 0;
function row(overrides: Partial<Category> & Pick<Category, 'slug' | 'name'>): Category {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    kind: 'business',
    parentId: null,
    icon: null,
    imageUrl: null,
    synonyms: [],
    seo: {},
    status: 'active',
    position: 0,
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

const MANY = Array.from({ length: 250 }, (_, index) =>
  row({ slug: `kind-${index}`, name: `Kind ${String(index).padStart(3, '0')}` }),
);
const NEWEST = row({
  slug: 'p32-new',
  name: 'P32 new',
  updatedAt: '2026-12-06T12:00:00.000Z',
});
const CAFE = row({ slug: 'cafes', name: 'Cafés', synonyms: ['espresso bar'] });
const ROWS = [...MANY, CAFE, NEWEST];

describe('categoriesShown', () => {
  it('draws at most a hundred, the most recently changed first', () => {
    const { shown, matched } = categoriesShown(ROWS, '');
    expect(shown).toHaveLength(CONSOLE_ROWS);
    expect(shown[0]?.slug).toBe('p32-new');
    expect(matched).toBe(ROWS.length);
  });

  it('finds by name, slug or synonym, every word, accents and case ignored', () => {
    expect(categoriesShown(ROWS, 'cafe').shown.map((r) => r.slug)).toEqual(['cafes']);
    expect(categoriesShown(ROWS, 'ESPRESSO bar').shown.map((r) => r.slug)).toEqual(['cafes']);
    expect(categoriesShown(ROWS, 'kind-12').shown.map((r) => r.slug)).toEqual([
      'kind-12',
      'kind-120',
      'kind-121',
      'kind-122',
      'kind-123',
      'kind-124',
      'kind-125',
      'kind-126',
      'kind-127',
      'kind-128',
      'kind-129',
    ]);
  });

  it('counts every match and draws the first hundred, alphabetically', () => {
    const { shown, matched } = categoriesShown(ROWS, 'kind');
    expect(matched).toBe(250);
    expect(shown).toHaveLength(CONSOLE_ROWS);
    expect(shown[0]?.name).toBe('Kind 000');
  });
});

describe('consoleQueryOf', () => {
  it('reads one trimmed value, the first of a repeated one', () => {
    expect(consoleQueryOf(undefined)).toBe('');
    expect(consoleQueryOf('  bowling ')).toBe('bowling');
    expect(consoleQueryOf(['golf', 'tennis'])).toBe('golf');
    expect(consoleQueryOf('x'.repeat(300))).toHaveLength(100);
  });
});
