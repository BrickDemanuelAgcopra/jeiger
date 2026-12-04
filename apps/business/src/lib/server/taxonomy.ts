import 'server-only';

/**
 * The category and attribute catalogues the listing editor draws from
 * (`TAX-1`, `TAX-3`).
 *
 * Both routes are `@Public()` — a taxonomy is a published vocabulary, not a
 * secret — so these reads carry a token only because `readApi` always does.
 *
 * ## Only `active` rows
 *
 * A category an administrator disabled leaves the public list, which is what
 * "disabled" means: a form that offered one would let a business file itself
 * under something that has stopped existing for every consumer filter. The
 * business's *current* categories are read from the listing, so an existing
 * assignment to a since-disabled category still renders.
 */

import type { AttributeGroupWithAttributes, Category } from '@jeiger/contracts';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export async function businessCategories(): Promise<ReadResult<Category[]>> {
  return readApi<Category[]>(
    `/taxonomy/categories${queryString({ kind: 'business', status: 'active' })}`,
  );
}

/**
 * The product tree, for the product editor (`TAX-1`, `BIZ-3`, TASK-257).
 *
 * The taxonomy keeps a business tree and a product tree under the same names
 * and slugs. The home page's category bands and `?category=` pages read the
 * product tree, so a product filed under the business "Food & Drink" was on
 * no band at all; the API now refuses a business category on a product.
 */
export async function productCategories(): Promise<ReadResult<Category[]>> {
  return readApi<Category[]>(
    `/taxonomy/categories${queryString({ kind: 'product', status: 'active' })}`,
  );
}

/**
 * The attribute tree, narrowed to one category's families.
 *
 * `TAX-3` maps families to categories, so a restaurant is asked about outdoor
 * seating and a dentist is not. Passing the listing's primary category is what
 * makes the amenity list relevant rather than a list of every attribute on the
 * platform.
 */
export async function attributeTree(
  categoryId?: string,
): Promise<ReadResult<AttributeGroupWithAttributes[]>> {
  return readApi<AttributeGroupWithAttributes[]>(
    `/taxonomy/attributes${queryString({ categoryId })}`,
  );
}
