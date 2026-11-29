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
import type { CategoryLeaf, CategoryRoot, CategorySelection } from '@jeiger/contracts';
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
  'events-venues': 'party-popper',
  'sports-recreation': 'trophy',
  'hotels-lodging': 'bed-double',
  'food-drink': 'utensils',
  'coffee-tea': 'coffee',
  'flowers-gifts': 'flower-2',
  'arts-experiences': 'palette',
  'fashion-accessories': 'shirt',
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
 * The sections a home page is drawn in (TASK-250b; owner 2026-11-29: cards
 * "categorized and placed where they belong", a heading for each category).
 *
 * The whole page is one section per root, in the tree's order (venues and
 * courts first). A chosen root with two or more kinds is one section per kind.
 * A chosen kind, or a root with a single kind, is no sections: the page is the
 * one filtered feed, which is already that one category.
 */
export function sectionGroupsOf(
  tree: readonly CategoryRoot[],
  selection: CategorySelection | null,
): CategorySectionGroup[] {
  if (selection === null) {
    return tree.map((root) => ({ leaf: root, href: categoryHref(root) }));
  }
  if (selection.child !== null || selection.root.children.length < 2) return [];
  const { root } = selection;
  return root.children.map((child) => ({ leaf: child, href: categoryHref(root, child) }));
}
