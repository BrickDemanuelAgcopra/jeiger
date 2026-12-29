/**
 * Search, taxonomy and business detail — the discovery half of Phase 1
 * (`SRCH-1`, `BIZ-5`, `BIZ-6`, `TAX-1`…`TAX-4`).
 *
 * One module rather than three, because the screens use them together: the
 * search screen needs the filter panel *and* the category list, and a business
 * page needs the listing, its hours and its products. Splitting them by
 * server-side module would mirror `apps/api`'s folders rather than what the app
 * asks for.
 *
 * ## The filter panel is server-driven, and that is `TAX-1`…`TAX-4`
 *
 * `GET /search/filters` answers with the groups, the controls and the options —
 * built from the taxonomy an administrator edits. So the filter sheet renders
 * from data rather than from a hard-coded list, and a category added in the
 * admin console appears on the phone without a store release. A client that
 * hard-coded "Price · Rating · Open now" would be a second, stale copy of a
 * catalogue that already exists.
 *
 * ## The map sends bounds, not a centre and a radius
 *
 * `SearchQuerySchema` carries both and refuses both at once ("a search is
 * either a radius around a point or a map viewport"). The map view sends what
 * the user is looking at; the list view sends their position and a radius. A
 * centre-plus-radius derived from a rectangle would always either clip results
 * the user can see or fetch ones they cannot.
 *
 * ## Why the query is flattened here
 *
 * `GET /search` takes scalars and repeated values, not a nested object — a
 * bounding box arrives as `north`/`south`/`east`/`west` and an array as a
 * repeated parameter. The names are `SearchQueryDto`'s, and they are written
 * out once here so the list screen and the map screen cannot disagree about the
 * encoding. (`lon`, not `lng`: the API's own spelling.)
 */

import { File } from 'expo-file-system';
import {
  MasonryCategoriesSchema,
  productTreeInUse,
  BusinessSchema,
  CategorySchema,
  CertifiedProgramBadgeSchema,
  ProductSchema,
  ProductViewFieldsSchema,
  PublicLicenceReadSchema,
  type PublicLicence,
  type ProductViewFields,
  ProductSummarySchema,
  SearchFilterPanelSchema,
  SearchResponseSchema,
  VenueCalendarAvailabilitySchema,
  VenueResultSchema,
  VenueTypeSchema,
  VoiceSearchResultSchema,
  dietaryMarksOf,
  productCategoryTree,
  type Category,
  type CategoryRoot,
  type AttributeCatalogueGroup,
  type DietaryMark,
  type Product,
  type SearchFilterPanel,
  type SearchQuery,
  type SearchResponse,
  type VenueCalendarAvailability,
  type VenueType,
  type VoiceSearchResult,
} from '@jeiger/contracts';
import { z } from 'zod';

import { clientPlatform } from '../platform';
import { api, ApiError, query } from './client';
import { listOf } from './shapes';

/* ------------------------------------------------------------------ search */

/**
 * What a screen passes in.
 *
 * A subset of `SearchQuery` — the filters Phase 1's screens actually offer —
 * rather than the whole shape, so an unsupported field is a compile error
 * instead of a parameter the API silently ignores. `attributes` is deliberately
 * absent until the filter sheet renders attribute controls (q851: the phone's
 * search has no attribute filters yet, though TASK-291 seeded Yelp's).
 */
export type SearchInput = Pick<
  SearchQuery,
  | 'q'
  | 'types'
  | 'categoryIds'
  | 'locationId'
  | 'near'
  | 'radiusKm'
  | 'bounds'
  | 'openNow'
  | 'priceLevels'
  | 'minRating'
  | 'venueCapable'
  | 'hasMedia'
  | 'formats'
  | 'timesOfDay'
  | 'sort'
  | 'cursor'
  | 'limit'
>;

/** `GET /search` — `SRCH-1`. */
export async function search(input: SearchInput): Promise<SearchResponse> {
  // `platform`: search's sponsored results are targeted by it (q505, TASK-094h).
  return api(
    { path: `/search${searchQueryString(input)}`, platform: clientPlatform() },
    SearchResponseSchema.loose(),
  );
}

/**
 * The query string for a search.
 *
 * Exported because it is the part worth testing: array encoding and the
 * bounds/near split are both easy to get subtly wrong, and the failure is a
 * search that quietly ignores a filter the user set.
 */
export function searchQueryString(input: SearchInput): string {
  return query({
    q: input.q,
    // Repeated parameters, which is what `@QueryArray()` on the API parses. A
    // comma-joined string would arrive as one value containing a comma.
    types: input.types,
    categoryIds: input.categoryIds,
    locationId: input.locationId,
    lat: input.near?.latitude,
    lon: input.near?.longitude,
    radiusKm: input.radiusKm,
    north: input.bounds?.north,
    south: input.bounds?.south,
    east: input.bounds?.east,
    west: input.bounds?.west,
    openNow: input.openNow,
    priceLevels: input.priceLevels,
    minRating: input.minRating,
    venueCapable: input.venueCapable,
    hasMedia: input.hasMedia,
    formats: input.formats,
    timesOfDay: input.timesOfDay,
    sort: input.sort,
    cursor: input.cursor,
    limit: input.limit,
  });
}

/* ------------------------------------------------------------ voice search */

/** A transcription is a vendor round trip; `search.voice.timeoutMs` bounds its half. */
const VOICE_TIMEOUT_MS = 45_000;

/**
 * The multipart body `POST /search/voice` takes: one `audio` part and nothing
 * else — the API runs `forbidNonWhitelisted`, so a stray field would turn every
 * recording into a 400 that reads like a rejected format.
 *
 * The part is an `expo-file-system` `File` for the recorder's URI, never React
 * Native's `{ uri, name, type }` literal, which Expo's `fetch` refuses before a
 * request leaves the phone (PRD §12 q849, `media.ts`). `file` is injectable for
 * the test, which runs where the native module does not.
 */
export function voiceSearchForm(
  uri: string,
  // `File` implements `Blob` at runtime; see `uploadForm` for the cast.
  file: (uri: string) => Blob = (at) => new File(at) as unknown as Blob,
): FormData {
  const form = new FormData();
  form.append('audio', file(uri));
  return form;
}

/**
 * `POST /search/voice` — a recording becomes a transcript and, when a prompt is
 * written, what it was understood as (`SRCH-2`). Needs a session (a per-call
 * vendor charge, q570). **Refuses rather than degrading** (q567): 503 off or no
 * provider, 413 too long, 415 not audio — thrown as an `ApiError` for the screen
 * to word by status, since a 5xx carries no message of its own.
 */
export async function voiceSearch(uri: string): Promise<VoiceSearchResult> {
  return api(
    {
      method: 'POST',
      path: '/search/voice',
      rawBody: voiceSearchForm(uri),
      timeoutMs: VOICE_TIMEOUT_MS,
    },
    VoiceSearchResultSchema,
  );
}

/** `GET /search/filters` — the panel the filter sheet is built from. */
export async function searchFilters(entityType?: string): Promise<SearchFilterPanel> {
  return api({ path: `/search/filters${query({ entityType })}` }, SearchFilterPanelSchema.loose());
}

/* ---------------------------------------------------------------- taxonomy */

/**
 * `GET /taxonomy/categories`.
 *
 * Answers with a bare array rather than `{ items }` — the one endpoint in this
 * module that does, and worth naming so the next reader does not "fix" it.
 */
export async function categories(): Promise<readonly Category[]> {
  return api({ path: '/taxonomy/categories' }, z.array(CategorySchema.loose()));
}

/**
 * TASK-250 · `HOME-1`: the product catalogue's roots and kinds, venues and
 * courts first (`productCategoryTree`, the rule the web header applies). A
 * failure is an empty tree: the home feed draws no chips rather than an error.
 */
export async function productCategories(): Promise<readonly CategoryRoot[]> {
  try {
    const rows = await api(
      { path: `/taxonomy/categories${query({ kind: 'product' })}` },
      z.array(CategorySchema.loose()),
    );
    // TASK-273: the tree mirrors Yelp's list; the home screen draws the kinds
    // that have something in them, and no kinds when that is unreadable.
    return productTreeInUse(productCategoryTree(rows), await productCategoriesInUse());
  } catch {
    return [];
  }
}

/** `GET /feed/masonry/categories` (TASK-273), or `null` when unreadable. */
async function productCategoriesInUse(): Promise<ReadonlySet<string> | null> {
  try {
    const answer = await api({ path: '/feed/masonry/categories' }, MasonryCategoriesSchema);
    return new Set(answer.categoryIds);
  } catch {
    return null;
  }
}

/** Only the two fields `declaredAttributeKeys` needs; the catalogue carries far more. */
const AttributeCatalogueSchema = z.array(
  z
    .object({
      attributes: z.array(z.object({ id: z.string(), key: z.string() }).loose()),
    })
    .loose(),
);

/**
 * `GET /taxonomy/attributes`, as id → key — what turns a listing's attribute
 * rows into the keys `resolveBusinessActions` reads (P94e: Reserve and Join
 * Waitlist are keyed on the `reservations` and `waitlist` attributes, q542).
 *
 * A failed read is an empty map, the web's `attributeKeysById` posture: no
 * catalogue means no attribute-backed button, which is also what a catalogue
 * with nothing in it gives.
 */
export async function attributeKeysById(): Promise<ReadonlyMap<string, string>> {
  try {
    const groups = await api({ path: '/taxonomy/attributes' }, AttributeCatalogueSchema);
    return new Map(
      groups.flatMap((group) => group.attributes.map((attribute) => [attribute.id, attribute.key])),
    );
  } catch {
    return new Map();
  }
}

/** The slice of the catalogue `listingAttributeSections` reads (TASK-291). */
const AttributeSectionsCatalogueSchema = z.array(
  z
    .object({
      key: z.string(),
      label: z.string(),
      status: z.string(),
      position: z.number(),
      attributes: z.array(
        z
          .object({
            id: z.string(),
            key: z.string(),
            label: z.string(),
            type: z.string(),
            status: z.string(),
            position: z.number(),
            options: z.array(
              z
                .object({
                  id: z.string(),
                  label: z.string(),
                  status: z.string(),
                  position: z.number(),
                })
                .loose(),
            ),
          })
          .loose(),
      ),
    })
    .loose(),
);

/**
 * `GET /taxonomy/attributes`, whole — what `listingAttributeSections` turns a
 * listing's answers into "Amenities and more" and "Services offered" with
 * (TASK-291). Never throws: a failed read draws neither section, and the name,
 * address and phone number still render.
 */
export async function attributeCatalogue(): Promise<readonly AttributeCatalogueGroup[]> {
  try {
    return await api({ path: '/taxonomy/attributes' }, AttributeSectionsCatalogueSchema);
  } catch {
    return [];
  }
}

/** The slice of the catalogue `dietaryMarksOf` reads (P98c). */
const DietaryCatalogueSchema = z.array(
  z
    .object({
      key: z.string(),
      status: z.string(),
      attributes: z.array(
        z
          .object({ key: z.string(), label: z.string(), status: z.string(), position: z.number() })
          .loose(),
      ),
    })
    .loose(),
);

/**
 * The catalogued dietary marks a dish may carry (P98c · `RST-3`, q885), read
 * by `@jeiger/contracts`' `dietaryMarksOf` — the web's and the service's
 * reading. A failed read is no marks: the dish is drawn without its labels.
 */
export async function dietaryMarks(): Promise<readonly DietaryMark[]> {
  try {
    return dietaryMarksOf(await api({ path: '/taxonomy/attributes' }, DietaryCatalogueSchema));
  } catch {
    return [];
  }
}

/* ---------------------------------------------------------------- business */

/**
 * `GET /businesses/:idOrSlug` — `BIZ-5`.
 *
 * Takes a slug or a uuid, because a deep link carries a slug
 * (`https://jeiger.com/biz/nori-ramen`) and a search result carries an id.
 */
export async function business(idOrSlug: string): Promise<Listing> {
  return api({ path: `/businesses/${encodeURIComponent(idOrSlug)}` }, ListingSchema);
}

/**
 * TASK-328 · what stands behind a listing's Verified License badge
 * (`GET /businesses/:id/licence`). `null` when there is nothing to show and
 * for any failure: it is one line of a screen, and the listing is still a
 * listing without it.
 */
export async function listingLicence(businessId: string): Promise<PublicLicence | null> {
  try {
    const read = await api(
      { path: `/businesses/${encodeURIComponent(businessId)}/licence` },
      PublicLicenceReadSchema,
    );
    return read.licence;
  } catch {
    return null;
  }
}

/**
 * The listing as `GET /businesses/:idOrSlug` **publishes** it — not the row.
 *
 * `BusinessSchema` describes the stored listing, whose categories are join rows
 * (`categories: [{ categoryId, isPrimary }]`); the public projection flattens
 * them to `categoryIds` + `primaryCategoryId` (`business-listing.controller.ts`),
 * the shape the web's `ApiBusinessSchema` already reads. Parsing the response
 * with the row schema refused **every** listing on the phone — found by P89's
 * Detox run, the first device run of this screen since the projection changed.
 * `.loose()`, because the projection carries more than the phone draws.
 */
export const ListingSchema = BusinessSchema.omit({ categories: true })
  .extend({
    categoryIds: z.array(z.string()),
    primaryCategoryId: z.string().nullable(),
    /**
     * TASK-106h · q1101. The badges the API computed, and the Certified Partner
     * programs behind a `certified` one — each with its own label, and the id
     * its fair-price ranges are read by. Empty exactly when there is no
     * `certified` badge.
     */
    badges: z.array(z.string()),
    certifiedPrograms: z.array(CertifiedProgramBadgeSchema),
    /**
     * The country the listing's rules resolve at — its location's, never the
     * free-text address — which the fair-price ranges are read for (q1138).
     */
    region: z.string().nullable(),
  })
  .loose();
export type Listing = z.infer<typeof ListingSchema>;

/**
 * `BIZ-6`'s open/closed state, resolved server-side.
 *
 * The state travels as a field rather than being computed on the phone, and
 * that is the whole point: "open now" depends on the listing's timezone, its
 * dated overrides and its approved closures, and a client computing it from a
 * weekly grid would be wrong for anyone travelling — which, on a local
 * discovery app, is most of the people looking.
 *
 * Loosely typed deliberately: `ScheduleResponse` in `apps/api` declares four of
 * its fields as `unknown`, because the shapes belong to `business-hours.ts` and
 * Swagger cannot express them. A stricter shape here would be a third opinion
 * about a contract that already has two.
 */
export const ScheduleSchema = z
  .object({
    timezone: z.string().nullable(),
    openState: z.object({ state: z.string() }).loose().nullable(),
  })
  .loose();
export type Schedule = z.infer<typeof ScheduleSchema>;

export async function businessHours(idOrSlug: string): Promise<Schedule> {
  return api({ path: `/businesses/${encodeURIComponent(idOrSlug)}/hours` }, ScheduleSchema);
}

/* ---------------------------------------------------------------- products */

/** `GET /products/search` — the products on a business page, and the search tab. */
export async function productSearch(input: {
  readonly businessId?: string;
  readonly q?: string;
  readonly cursor?: string;
  readonly limit?: number;
}) {
  return api(
    { path: `/products/search${query({ ...input })}` },
    z.object({ items: z.array(ProductSummarySchema.loose()), hasMore: z.boolean() }).loose(),
  );
}

/**
 * `GET /products/:productId` — the product sheet a card opens, with the view's
 * people counts and, signed in, the viewer's own like, Wishlist and rating
 * (TASK-182, q1292). Optional, so an API that predates them still opens it.
 */
export async function product(productId: string): Promise<ProductView> {
  return api({ path: `/products/${productId}` }, ProductViewSchema);
}

const ProductViewSchema = ProductSchema.extend(ProductViewFieldsSchema.partial().shape).loose();
export type ProductView = Product & Partial<ProductViewFields>;

/**
 * `GET /businesses/venues` — venue-capable listings (`BIZ-5`, and P44's venue
 * binding).
 *
 * Here rather than in a Phase-2 module because searching *for* a venue is a
 * Phase-1 discovery surface: `TASK-033`'s acceptance criterion is that a
 * venue-capable product appears in venue search, and the phone has to be able to
 * show it.
 *
 * Parsed as what the route answers, `VenueResult` (TASK-240): it had been read
 * with the full listing's `BusinessSchema`, whose `description`, `specialties`
 * and timestamps a search row does not carry. `venueTypeId` narrows the search
 * to venues offering that venue type, and each row names the types it offers.
 */
export async function venues(input: {
  readonly q?: string;
  readonly categoryId?: string;
  readonly venueTypeId?: string;
}) {
  return api(
    { path: `/businesses/venues${query({ ...input })}` },
    listOf(VenueResultSchema.loose()),
  );
}

/**
 * `GET /taxonomy/venue-types` — the active venue types and their fields
 * (TASK-240, `TAX-5`): the venue search's filter and the event's venue-detail
 * form are drawn from it, so a type an administrator adds appears with no
 * release.
 */
export async function venueTypes(): Promise<readonly VenueType[]> {
  const page = await api({ path: '/taxonomy/venue-types' }, listOf(VenueTypeSchema.loose()));
  return page.items;
}

/**
 * TASK-290 (`EVT-25`): `GET /businesses/:businessId/venue-availability` — the
 * Game screen's court calendar, the web's `VenueAvailabilityCalendar` read.
 * Public on the API. `null` for any 404 (the flag off, the offer not here), so
 * the screen simply draws no calendar.
 */
export async function venueAvailability(
  businessId: string,
  input: {
    readonly venueTypeKey: string;
    readonly from: string;
    readonly days: number;
    readonly durationMin: number;
    readonly units: number;
  },
): Promise<VenueCalendarAvailability | null> {
  try {
    return await api(
      {
        path: `/businesses/${encodeURIComponent(businessId)}/venue-availability${query({ ...input })}`,
      },
      VenueCalendarAvailabilitySchema,
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/* ---------------------------------------------------------------- catalogs */

/**
 * `GET /taxonomy/catalogs/:catalog` — the content catalogues (`TAX-4`).
 *
 * A profile field whose `options` are `{ source: 'catalog' }` points at one of
 * these by name rather than by a join, because the taxonomy module owns
 * `catalog_items` and `profile` never reads that table. So the *client* is what
 * resolves the reference: one fetch per catalogue, shared by every field that
 * names it.
 *
 * Only the four fields an option control needs. A catalogue row also carries a
 * description, a locale and a metadata blob, and a picker that read them would
 * be re-implementing the admin console.
 */
export const CatalogOptionSchema = z
  .object({ key: z.string(), label: z.string(), position: z.number(), status: z.string() })
  .loose();
export type CatalogOption = z.infer<typeof CatalogOptionSchema>;

export async function catalogOptions(catalog: string): Promise<readonly CatalogOption[]> {
  const items = await api(
    { path: `/taxonomy/catalogs/${encodeURIComponent(catalog)}` },
    z.array(CatalogOptionSchema),
  );

  // Disabled rows stay in the table so existing answers keep their label, and
  // are not offered as new choices. Sorting here rather than trusting the
  // endpoint's order is one line against a picker in an arbitrary order.
  // `.sort()` on the array `.filter()` just made, not `.toSorted()` — Hermes
  // has neither `toSorted` nor the rest of the ES2023 change-by-copy family
  // (see `app/profile/edit.tsx`, where the same call crashed a screen).
  const active = items.filter((item) => item.status === 'active');
  active.sort((left, right) => left.position - right.position);
  return active;
}
