/**
 * The photo behind a root's "Browse by category" tile (TASK-305 · `HOME-1`;
 * owner 2026-12-27), by the root's slug. Decoration only: the tile's name is
 * its text, so a root with no photo keeps the plain glass tile and its icon.
 *
 * Imported rather than served from `public/`: the file gets a content hash,
 * so a replaced photo is a new address and an old one may be cached for ever.
 * Where each came from is in `assets/categories/CREDITS.md`.
 */

import type { StaticImageData } from 'next/image';

import arts from '@/assets/categories/arts-experiences.jpg';
import coffee from '@/assets/categories/coffee-tea.jpg';
import events from '@/assets/categories/events-venues.jpg';
import fashion from '@/assets/categories/fashion-accessories.jpg';
import flowers from '@/assets/categories/flowers-gifts.jpg';
import food from '@/assets/categories/food-drink.jpg';
import sports from '@/assets/categories/sports-recreation.jpg';

const ROOT_IMAGES: ReadonlyMap<string, StaticImageData> = new Map([
  ['arts-experiences', arts],
  ['coffee-tea', coffee],
  ['events-venues', events],
  ['fashion-accessories', fashion],
  ['flowers-gifts', flowers],
  ['food-drink', food],
  ['sports-recreation', sports],
]);

export function categoryImageOf(slug: string): StaticImageData | null {
  return ROOT_IMAGES.get(slug) ?? null;
}
