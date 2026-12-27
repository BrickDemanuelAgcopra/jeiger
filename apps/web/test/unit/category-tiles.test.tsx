/**
 * "Browse by category" tiles with a photo behind the words (TASK-305 ·
 * `HOME-1`): the photo is decoration, the link's name is still the category's,
 * and a root with no photo keeps the plain tile.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { CategoryTiles } from '@/components/feed/category-rail';
import { categoryImageOf } from '@/lib/category-images';

const root = (slug: string, name: string) => ({ id: `id-${slug}`, slug, name, children: [] });
const draw = (...tree: ReturnType<typeof root>[]) =>
  render(<CategoryTiles tree={tree} heading="Browse by category" moreLabel={(n) => `+${n}`} />);

afterEach(cleanup);

describe('CategoryTiles', () => {
  it('puts a decorative photo behind the name', () => {
    const { container } = draw(root('coffee-tea', 'Coffee & Tea'));
    expect(screen.getByRole('link', { name: 'Coffee & Tea' }).getAttribute('href')).toBe(
      '/?category=coffee-tea',
    );
    const photo = container.querySelector('[data-slot="category-photo"]');
    expect(photo?.getAttribute('aria-hidden')).toBe('true');
    expect(photo?.querySelector('img')?.getAttribute('alt')).toBe('');
  });

  it('keeps the plain tile for a category with no photo', () => {
    const { container } = draw(root('pets', 'Pets'));
    expect(screen.getByRole('link', { name: 'Pets' })).toBeDefined();
    expect(container.querySelector('img')).toBeNull();
  });

  it('has a different photo for each category on the launch home page', () => {
    const slugs = [
      'arts-experiences',
      'coffee-tea',
      'events-venues',
      'fashion-accessories',
      'flowers-gifts',
      'food-drink',
      'sports-recreation',
    ];
    const photos = slugs.map((slug) => categoryImageOf(slug));
    expect(photos).not.toContain(null);
    expect(new Set(photos.map((photo) => JSON.stringify(photo))).size).toBe(slugs.length);
  });
});
