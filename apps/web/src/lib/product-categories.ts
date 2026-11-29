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
import type { Category } from '@jeiger/contracts';
import type { IconName } from '@jeiger/ui';

export interface CategoryLeaf {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface CategoryRoot extends CategoryLeaf {
  readonly children: readonly CategoryLeaf[];
}

/** The roots drawn as their own header menus, in this order (launch catalogue slugs). */
export const FEATURED_CATEGORY_SLUGS = ['events-venues', 'sports-recreation'] as const;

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

function bySiblingOrder(a: Category, b: Category): number {
  return a.position - b.position || a.name.localeCompare(b.name);
}

function featuredRank(slug: string): number {
  const index = (FEATURED_CATEGORY_SLUGS as readonly string[]).indexOf(slug);
  return index === -1 ? FEATURED_CATEGORY_SLUGS.length : index;
}

function leafOf(row: Category): CategoryLeaf {
  return { id: row.id, slug: row.slug, name: row.name };
}

/**
 * Active product roots with their active kinds, featured roots first.
 *
 * Rows of another kind are ignored rather than trusted, and a kind whose root
 * is inactive or missing is not drawn: a link to a filter nobody can reach
 * from the header would be a page of nothing.
 */
export function productCategoryTree(rows: readonly Category[]): CategoryRoot[] {
  const active = rows.filter((row) => row.kind === 'product' && row.status === 'active');
  const roots = active
    .filter((row) => row.parentId === null)
    .toSorted((a, b) => featuredRank(a.slug) - featuredRank(b.slug) || bySiblingOrder(a, b));
  return roots.map((root) => ({
    id: root.id,
    slug: root.slug,
    name: root.name,
    children: active
      .filter((row) => row.parentId === root.id)
      .toSorted(bySiblingOrder)
      .map(leafOf),
  }));
}

/** The featured roots that exist in this tree, in featured order. */
export function featuredRoots(tree: readonly CategoryRoot[]): CategoryRoot[] {
  return tree.filter((root) => featuredRank(root.slug) < FEATURED_CATEGORY_SLUGS.length);
}

/** `/?category=<root>[&sub=<kind>]` — the home page, filtered. */
export function categoryHref(root: CategoryLeaf, child?: CategoryLeaf): Route {
  const params = new URLSearchParams({ category: root.slug });
  if (child !== undefined) params.set('sub', child.slug);
  return `/?${params.toString()}` as Route;
}

export interface CategorySelection {
  readonly root: CategoryRoot;
  readonly child: CategoryLeaf | null;
  /** What the feed filters on: the kind when one is chosen, else the root (and its subtree). */
  readonly categoryId: string;
}

/**
 * Read `?category=` and `?sub=` against the tree.
 *
 * An unknown root is no filter (the whole feed, not an empty page); an unknown
 * kind under a known root is the root. A repeated parameter arrives as an
 * array, and only its first value is read.
 */
export function selectedCategory(
  tree: readonly CategoryRoot[],
  category: string | readonly string[] | undefined,
  sub: string | readonly string[] | undefined,
): CategorySelection | null {
  const rootSlug = typeof category === 'string' ? category : category?.[0];
  const childSlug = typeof sub === 'string' ? sub : sub?.[0];
  const root = tree.find((row) => row.slug === rootSlug);
  if (root === undefined) return null;
  const child = root.children.find((row) => row.slug === childSlug) ?? null;
  return { root, child, categoryId: child?.id ?? root.id };
}
