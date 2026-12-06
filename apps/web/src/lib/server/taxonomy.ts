import 'server-only';

/**
 * The taxonomy, as this app reads it (`TAX-1`, `TAX-2`, feature map §3).
 *
 * Every route on `TaxonomyController` is `@Public()` — "feature map §3 puts the
 * catalogue on every surface" — and every answer is identical for every
 * visitor, which makes the whole of this file cacheable with nothing to key on.
 *
 * `hours`, the same profile `cachedOauthProviders` takes and for the same
 * reason: an administrator adding a category is a deliberate act, and taking up
 * to an hour to appear in a filter panel is not a security boundary. An
 * administrator who wants it sooner has `updateTag`.
 */

import { cacheLife, cacheTag } from 'next/cache';
import { connection } from 'next/server';
import {
  MasonryCategoriesSchema,
  VenueTypeListSchema,
  productTreeInUse,
  type Category,
  type CategoryKind,
  type Topic,
  type VenueType,
} from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { productCategoryTree, type CategoryRoot } from '@/lib/product-categories';

export const TAXONOMY_CACHE_TAG = 'taxonomy';

/**
 * The categories of one kind, flat.
 *
 * Flat rather than the tree: the filter panel and the add-a-business form both
 * want a list to pick from, and `GET /taxonomy/categories` serves the flat form
 * by default. A page that needs the hierarchy asks for it.
 */
export async function categories(kind: CategoryKind): Promise<readonly Category[]> {
  try {
    return await categoriesOrThrow(kind);
  } catch {
    // An unreachable taxonomy means a form with no category picker, which the
    // form renders as such. It is not worth an error page — the rest of a
    // search still works, and `TAX-1` seeds no categories anyway, so an empty
    // list is a state every installation starts in.
    return [];
  }
}

/**
 * The cached read. It **throws** on a failure rather than answering `[]`, so a
 * failure is never cached (TASK-249): an empty answer cached for `hours` —
 * from a blip, or from a build with no API to ask — left the header with no
 * categories on prod until the entry aged out.
 */
async function categoriesOrThrow(kind: CategoryKind): Promise<readonly Category[]> {
  'use cache';
  // TASK-250b: the product tree is the header and the home page's sections,
  // and the launch catalogue is seeded straight into the database (no admin
  // write to call `updateTag`) — an hour of a missing root after a seed is
  // what prod showed. Minutes for it; the other kinds keep hours.
  cacheLife(kind === 'product' ? 'minutes' : 'hours');
  cacheTag(TAXONOMY_CACHE_TAG);

  return apiFetch<Category[]>({ path: `/taxonomy/categories?kind=${kind}` });
}

/** Category labels by id, for rendering a listing's categories. */
export async function categoryLabels(kind: CategoryKind): Promise<ReadonlyMap<string, string>> {
  return new Map((await categories(kind)).map((category) => [category.id, category.name]));
}

/** Every topic an event or group can be tagged with (`TAX-2`). */
export async function topics(): Promise<readonly Topic[]> {
  'use cache';
  cacheLife('hours');
  cacheTag(TAXONOMY_CACHE_TAG);

  try {
    return await apiFetch<Topic[]>({ path: '/taxonomy/topics' });
  } catch {
    return [];
  }
}

/**
 * TASK-240 (PRD §12 q1347): the active venue types, with the fields an event
 * held at each one asks (`GET /taxonomy/venue-types`). Parsed with the wire
 * schema, and an empty list when unreachable: the venue search then has no
 * type filter and the Create Event form no "Venue type" section.
 */
export async function venueTypes(): Promise<readonly VenueType[]> {
  'use cache';
  cacheLife('hours');
  cacheTag(TAXONOMY_CACHE_TAG);

  try {
    const parsed = VenueTypeListSchema.safeParse(
      await apiFetch<unknown>({ path: '/taxonomy/venue-types' }),
    );
    return parsed.success ? parsed.data.items : [];
  } catch {
    return [];
  }
}

/**
 * TASK-249 · `HOME-1`, `TAX-1`: the product roots and their kinds, featured
 * first — the header's sections and the home page's chips. Built from the
 * cached flat list, so it costs no request of its own.
 */
export async function productCategories(): Promise<CategoryRoot[]> {
  // Per request, never at build: the header is in the layout's shell, and a
  // build has no API to ask.
  await connection();
  const [rows, inUse] = await Promise.all([categories('product'), productCategoriesInUse()]);
  // TASK-273: the tree mirrors Yelp's list; a visitor is shown the kinds that
  // have something in them (`productTreeInUse`).
  return productTreeInUse(productCategoryTree(rows), inUse);
}

/**
 * TASK-273: the product categories with something in them
 * (`GET /feed/masonry/categories`), or `null` when unreadable — then the tree
 * keeps its roots and draws no kinds, never a thousand of them.
 */
async function productCategoriesInUse(): Promise<ReadonlySet<string> | null> {
  try {
    return new Set(await productCategoriesInUseOrThrow());
  } catch {
    return null;
  }
}

/** Cached for minutes like the product tree; a failure throws, so it is never cached. */
async function productCategoriesInUseOrThrow(): Promise<readonly string[]> {
  'use cache';
  cacheLife('minutes');
  cacheTag(TAXONOMY_CACHE_TAG);

  const parsed = MasonryCategoriesSchema.parse(
    await apiFetch<unknown>({ path: '/feed/masonry/categories' }),
  );
  return parsed.categoryIds;
}
