/**
 * The product category tree as the consumer shell draws it (TASK-249 · `HOME-1`,
 * `TAX-1`; feature map §3, §6; owner 2026-11-28).
 *
 * JEIGER is products, goods and services first — events and dating are what a
 * person does *with* them — so the header's sections are the catalogue's own
 * roots and their kinds, and the home page filters the masonry by them. The
 * old sections (Events, Groups, Talk, Dating) moved to the footer.
 *
 * Pure and client-safe: the header, the home page's chips and their tests all
 * read the same tree, built once from `GET /taxonomy/categories?kind=product`.
 *
 * ## The address is slugs, never ids
 *
 * `/?category=<root>&sub=<kind>`: a link somebody shares names what it shows,
 * and survives a category being re-created with a new id. A kind's slug is
 * unique only under its root (`categories_parent_slug_key`), which is why the
 * kind travels with its root rather than alone.
 *
 * ## Venues and courts lead
 *
 * The owner's ask: venues (function rooms, banquet halls, rooftops) and courts
 * are what a person builds a meetup or a date around, so those two roots come
 * first and get their own header menus (`FEATURED_CATEGORY_SLUGS`). Every
 * other root follows in the taxonomy's own order (position, then name).
 */

import type { Route } from 'next';
import {
  categorySectionsOf,
  type CategoryLeaf,
  type CategoryRoot,
  type CategorySelection,
} from '@jeiger/contracts';
import type { IconName } from '@jeiger/ui';

// TASK-250: the tree, the featured order and the selection moved to contracts
// so the phone applies the same rule; the web keeps its icons and its links.
export {
  FEATURED_CATEGORY_SLUGS,
  featuredRoots,
  productCategoryTree,
  selectedCategory,
  type CategoryLeaf,
  type CategoryRoot,
  type CategorySelection,
} from '@jeiger/contracts';

/** A root's icon by slug; anything unknown draws the grid. Presentation only. */
const ROOT_ICONS: Readonly<Record<string, IconName>> = {
  // TASK-273b: one per root, the Yelp group each mirrors.
  'sports-recreation': 'trophy',
  'arts-experiences': 'drama',
  automotive: 'car',
  'beauty-spas': 'sparkles',
  bicycles: 'bike',
  education: 'graduation-cap',
  'events-venues': 'party-popper',
  'financial-services': 'banknote',
  'food-drink': 'croissant',
  'coffee-tea': 'coffee',
  'health-medical': 'stethoscope',
  'home-services': 'house',
  'hotels-lodging': 'bed-double',
  'local-flavor': 'map-pin',
  'local-services': 'wrench',
  'mass-media': 'newspaper',
  nightlife: 'martini',
  pets: 'paw-print',
  'professional-services': 'briefcase',
  'public-services-government': 'landmark',
  'real-estate': 'key-round',
  'religious-organizations': 'church',
  restaurants: 'utensils',
  shopping: 'shopping-bag',
  'fashion-accessories': 'shirt',
  'flowers-gifts': 'flower-2',
};

export function categoryIconOf(slug: string): IconName {
  return ROOT_ICONS[slug] ?? 'layout-grid';
}

/** `/?category=<root>[&sub=<kind>]` — the home page, filtered. */
export function categoryHref(root: CategoryLeaf, child?: CategoryLeaf): Route {
  const params = new URLSearchParams({ category: root.slug });
  if (child !== undefined) params.set('sub', child.slug);
  return `/?${params.toString()}` as Route;
}

/** One heading and its cards on the home page (TASK-250b). */
export interface CategorySectionGroup {
  /** The category the section reads its cards with, and is headed by. */
  readonly leaf: CategoryLeaf;
  /** Its "See all": the whole feed, filtered to it. */
  readonly href: Route;
}

/**
 * The sections a home page is drawn in (TASK-250b): `categorySectionsOf` from
 * contracts — the rule the phone's home screen asks too — with each section's
 * "See all" link.
 */
export function sectionGroupsOf(
  tree: readonly CategoryRoot[],
  selection: CategorySelection | null,
): CategorySectionGroup[] {
  return categorySectionsOf(tree, selection).map((section) => ({
    leaf: section.leaf,
    href:
      section.child === null
        ? categoryHref(section.root)
        : categoryHref(section.root, section.child),
  }));
}
