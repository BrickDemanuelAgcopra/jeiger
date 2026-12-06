/**
 * The product category tree as the consumer surfaces draw it (TASK-249/TASK-250 ·
 * `HOME-1`, `TAX-1`; feature map §3, §6; owner 2026-11-28).
 *
 * JEIGER is products, goods and services first — events and dating are what a
 * person does *with* them — so the web header and the phone's home screen show
 * the catalogue's own roots and their kinds, and filter the masonry by them.
 * Built once from `GET /taxonomy/categories?kind=product`.
 *
 * TASK-250 moved this here from the web (`apps/web/src/lib/product-categories.ts`
 * re-exports it) before the phone's copy existed: two copies could order the
 * roots, or resolve a selection, differently. Written without ES2023 copy
 * methods (`toSorted`), which the phone's runtime may lack (q856).
 *
 * ## Venues and courts lead
 *
 * Venues (function rooms, banquet halls, rooftops) and courts are what a person
 * builds a meetup or a date around, so those two roots come first
 * (`FEATURED_CATEGORY_SLUGS`). Every other root follows in the taxonomy's own
 * order (position, then name).
 */

import { z } from 'zod';

import type { Category } from './taxonomy.js';

export interface CategoryLeaf {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
}

export interface CategoryRoot extends CategoryLeaf {
  readonly children: readonly CategoryLeaf[];
}

/** The roots drawn first and as their own header menus, in this order (launch catalogue slugs). */
export const FEATURED_CATEGORY_SLUGS = ['events-venues', 'sports-recreation'] as const;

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
  // In-place sorts of arrays `.filter()` just made, not `.toSorted()`: the phone
  // runs this on Hermes, which has no ES2023 change-by-copy methods (q856).
  const roots = active.filter((row) => row.parentId === null);
  // oxlint-disable-next-line unicorn/no-array-sort -- a fresh array; Hermes (q856)
  roots.sort((a, b) => featuredRank(a.slug) - featuredRank(b.slug) || bySiblingOrder(a, b));
  return roots.map((root) => {
    const children = active.filter((row) => row.parentId === root.id);
    // oxlint-disable-next-line unicorn/no-array-sort -- a fresh array; Hermes (q856)
    children.sort(bySiblingOrder);
    return { id: root.id, slug: root.slug, name: root.name, children: children.map(leafOf) };
  });
}

/**
 * `GET /feed/masonry/categories` (TASK-273): the product categories at least
 * one product the masonry could show is filed under.
 */
export const MasonryCategoriesSchema = z.object({ categoryIds: z.array(z.uuid()) }).strict();
export type MasonryCategories = z.infer<typeof MasonryCategoriesSchema>;

/**
 * The tree a visitor is shown: only the kinds that have something in them
 * (TASK-273 · `HOME-1`, `TAX-1`).
 *
 * The product tree mirrors Yelp's list since TASK-273, over a thousand kinds,
 * while a home page draws a section per kind of a chosen root and the header a
 * link per kind. So a kind stays only when `inUse` holds it, and a root only
 * when it or one of its remaining kinds is in use — except the featured roots,
 * which keep their header menus with nothing in them yet, as before.
 *
 * `inUse` unreadable (`null`): every root stays and **no kind does**, so a
 * root's page is the one filtered feed (`categorySectionsOf` answers none for
 * a root without kinds) rather than a feed read per kind.
 */
export function productTreeInUse(
  tree: readonly CategoryRoot[],
  inUse: ReadonlySet<string> | null,
): CategoryRoot[] {
  if (inUse === null) return tree.map((root) => ({ ...root, children: [] }));
  const out: CategoryRoot[] = [];
  for (const root of tree) {
    const children = root.children.filter((child) => inUse.has(child.id));
    const featured = featuredRank(root.slug) < FEATURED_CATEGORY_SLUGS.length;
    if (children.length > 0 || inUse.has(root.id) || featured) out.push({ ...root, children });
  }
  return out;
}

/** The featured roots that exist in this tree, in featured order. */
export function featuredRoots(tree: readonly CategoryRoot[]): CategoryRoot[] {
  return tree.filter((root) => featuredRank(root.slug) < FEATURED_CATEGORY_SLUGS.length);
}

export interface CategorySelection {
  readonly root: CategoryRoot;
  readonly child: CategoryLeaf | null;
  /** What the feed filters on: the kind when one is chosen, else the root (and its subtree). */
  readonly categoryId: string;
}

/**
 * Read a root slug and a kind slug against the tree.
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

/** One heading and its cards on a home screen (TASK-250b): a root, or one of its kinds. */
export interface CategorySection {
  readonly root: CategoryRoot;
  readonly child: CategoryLeaf | null;
  /** What the section reads its cards with and is headed by: the kind, else the root. */
  readonly leaf: CategoryLeaf;
}

/**
 * The sections a home screen is drawn in (TASK-250b; owner 2026-11-29: cards
 * "categorized and placed where they belong", a heading for each category).
 * The web page and the phone's home screen both ask this.
 *
 * Nothing chosen: one section per root, in the tree's order (venues and courts
 * first). A root chosen with two or more kinds: one section per kind. A kind
 * chosen, or a root with a single kind: none — the screen is the one filtered
 * feed, which is already that one category.
 */
export function categorySectionsOf(
  tree: readonly CategoryRoot[],
  chosen: { readonly root: CategoryRoot; readonly child: CategoryLeaf | null } | null,
): CategorySection[] {
  if (chosen === null) return tree.map((root) => ({ root, child: null, leaf: root }));
  if (chosen.child !== null || chosen.root.children.length < 2) return [];
  const { root } = chosen;
  return root.children.map((child) => ({ root, child, leaf: child }));
}

/** A category a product may be filed under, with the path the editor shows. */
export interface FileableCategory {
  readonly id: string;
  /** The root's name, then the kind's when there is one. */
  readonly path: readonly string[];
}

/**
 * The categories a product may be filed under: the **most specific** ones
 * (TASK-257b · `BIZ-3`, `TAX-1`). A root's kinds when it has any, else the root.
 *
 * Amazon, Etsy, Google Merchant Center and Shopify all ask a seller for the
 * most specific category that fits, and Etsy shows a listing on every parent
 * category's page. JEIGER's pages work the same way: a root's "See all" page
 * draws one section per kind (`categorySectionsOf`), and a root's band reads
 * its whole subtree. A product filed on a root that has kinds belongs to none
 * of those sections, which is what happened to the Horchata on prod.
 * `ProductService` refuses such a root on a change; this is the list the
 * dashboard offers, in the tree's order.
 */
export function fileableProductCategories(rows: readonly Category[]): FileableCategory[] {
  const out: FileableCategory[] = [];
  for (const root of productCategoryTree(rows)) {
    if (root.children.length === 0) {
      out.push({ id: root.id, path: [root.name] });
      continue;
    }
    for (const child of root.children) out.push({ id: child.id, path: [root.name, child.name] });
  }
  return out;
}
