import 'server-only';

/**
 * The taxonomy consoles' reads (`TAX-1`–`TAX-4`, feature map §3, §35, §40).
 *
 * One module for four §40 nodes across two sections, because they are four
 * views of the same module's tables: *Profiles ▸ Interests/Topics* and
 * *Profiles ▸ Prompts & Opening Moves* read `topics` and `catalog_items`;
 * *Businesses ▸ Categories/Services/Amenities/Attributes* reads `categories`,
 * `attribute_groups` and `category_feature_eligibility`.
 *
 * ## The public read is here too, deliberately
 *
 * {@link publicCategories} calls `/taxonomy/categories`, which is `@Public()`
 * and is what a consumer's filter list is built from. The Categories screen
 * shows it beside the administrative list for the same reason the Feature Flags
 * screen shows `/flags/evaluate` beside the rule: an operator who creates a
 * category wants to know it reached the surface, and "it is in the admin table"
 * does not answer that — a `disabled` category is in the admin table and in
 * nobody's filters. It is also what this task's first acceptance criterion
 * asserts.
 *
 * ## Every payload is parsed against the shared schema
 *
 * These rows carry discriminated unions (`AttributeFilterMapping`) and nested
 * records (`CategorySeo`, `CatalogItem.metadata`) that the editors write back.
 * A drifted payload rendering as an empty object would invite somebody to
 * "fill it in" and overwrite what was there.
 */

import {
  AttributeGroupSchema,
  AttributeOptionSchema,
  AttributeSchema,
  CatalogItemSchema,
  CategoryFeatureEligibilitySchema,
  CategorySchema,
  TopicSchema,
  VenueTypeListSchema,
  type Attribute,
  type AttributeGroup,
  type AttributeGroupWithAttributes,
  type AttributeWithOptions,
  type CatalogItem,
  type Category,
  type CategoryFeatureEligibility,
  type ContentCatalog,
  type Topic,
  type VenueType,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export type {
  Attribute,
  AttributeGroup,
  AttributeGroupWithAttributes,
  AttributeWithOptions,
  CatalogItem,
  Category,
  Topic,
};

/* ------------------------------------------------------------- categories */

export interface CategoryQuery {
  readonly kind?: string | undefined;
  readonly status?: string | undefined;
  readonly parentId?: string | undefined;
}

/** Every category, flat. The console builds the tree with `buildCategoryTree`. */
export async function listCategories(query: CategoryQuery = {}): Promise<ReadResult<Category[]>> {
  return parsed(
    await readApi<unknown>(
      `/admin/categories${queryString({
        kind: query.kind,
        status: query.status,
        parentId: query.parentId,
      })}`,
    ),
    CategorySchema.array(),
  );
}

/**
 * What the consumer filters actually offer.
 *
 * `@Public()`, unauthenticated, and it returns only what a visitor may see — so
 * a category created here appears in it only once it is `active`. That gap is
 * the point of showing both.
 */
export async function publicCategories(): Promise<ReadResult<Category[]>> {
  return parsed(await readApi<unknown>('/taxonomy/categories'), CategorySchema.array());
}

/* ------------------------------------------------------------ venue types */

/**
 * Every venue type, disabled ones included (TASK-240, `permission.taxonomy.read`).
 * There is no read by id: the editor finds its row in this list.
 */
export async function listVenueTypes(): Promise<ReadResult<VenueType[]>> {
  const result = parsed(await readApi<unknown>('/admin/venue-types'), VenueTypeListSchema);
  return result.ok ? { ok: true, data: result.data.items } : result;
}

/* ----------------------------------------------------------------- topics */

export async function listTopics(includeMerged = false): Promise<ReadResult<Topic[]>> {
  return parsed(
    await readApi<unknown>(
      `/admin/topics${queryString({ includeMerged: includeMerged ? 'true' : undefined })}`,
    ),
    TopicSchema.array(),
  );
}

/* --------------------------------------------------------------- catalogs */

export interface CatalogQuery {
  readonly catalog?: ContentCatalog | undefined;
  readonly locale?: string | undefined;
  readonly status?: string | undefined;
}

/**
 * `catalog_items`, optionally for one catalogue and locale.
 *
 * Every catalogue ships **empty**: no document names a single prompt, and
 * seeding "What's your go-to karaoke song?" would be writing product copy and
 * shipping it as behaviour. An empty screen here is the correct state, and it
 * says so rather than looking like a failed read.
 */
export async function listCatalogItems(
  query: CatalogQuery = {},
): Promise<ReadResult<CatalogItem[]>> {
  return parsed(
    await readApi<unknown>(
      `/admin/catalogs${queryString({
        catalog: query.catalog,
        locale: query.locale,
        status: query.status,
      })}`,
    ),
    CatalogItemSchema.array(),
  );
}

/* ------------------------------------------------------------- attributes */

/*
 * `AttributeGroupWithAttributes` and `AttributeWithOptions` are already
 * interfaces in `@jeiger/contracts` and `GET /admin/attribute-groups` serves
 * exactly the tree they describe — so only the *parser* is new here. Restating
 * the types would be a second definition of the same three levels.
 */
const AttributeGroupTreeSchema = AttributeGroupSchema.extend({
  attributes: z.array(AttributeSchema.extend({ options: z.array(AttributeOptionSchema) })),
});

export async function listAttributeGroups(
  query: { readonly status?: string; readonly categoryId?: string } = {},
): Promise<ReadResult<AttributeGroupWithAttributes[]>> {
  return parsed(
    await readApi<unknown>(
      `/admin/attribute-groups${queryString({
        status: query.status,
        categoryId: query.categoryId,
      })}`,
    ),
    AttributeGroupTreeSchema.array(),
  );
}

/* ------------------------------------------------------- eligibility rules */

/**
 * `category_feature_eligibility` — PDD §6 step 3's category half.
 *
 * Ships empty, and empty means "every category is eligible for everything".
 * A row is a deliberate narrowing: `venue.book` for the categories that are
 * venues, `event.create.date` for the ones a date happens at. The screen says
 * so, because an empty table here reads as "nothing is allowed" to anybody who
 * has not met the rule.
 */
export async function listCategoryEligibility(
  featureKey?: string,
): Promise<ReadResult<CategoryFeatureEligibility[]>> {
  return parsed(
    await readApi<unknown>(`/admin/category-eligibility${queryString({ featureKey })}`),
    CategoryFeatureEligibilitySchema.array(),
  );
}

/** A read result re-parsed against the shared schema, or `unavailable`. */
function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}
