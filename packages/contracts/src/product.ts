/**
 * Products — `BIZ-3`, and the data half of `HOME-2`, `HOME-3` and `HOME-6`
 * (PDD §5.2 `products`, PDD §7 step 4, feature map §6, §7, §40).
 *
 * A product is a business's catalogue entry, and it is the thing the whole
 * masonry feed is made of: `HOME-1`'s grid, `HOME-2`'s card, `EVT-5`'s Theme
 * search and `HOME-5`'s gift all name the same row. The listing it hangs off is
 * next door in `./business.js`.
 *
 * Two things in this file are *rules* rather than shapes, and both are here for
 * the reason `scoreBusinessDuplicate` and `evaluateOpenState` are:
 *
 *  - **`isProductUrlAllowed`** — feature map §6 and §7's "URL moderation". The
 *    admin console previewing a block-list and the API refusing a write have to
 *    apply the identical rule, and a rule that lives in one of them drifts.
 *  - **`productActionRequiresRating`** — `HOME-3`'s Rate carries a number and
 *    the other six card actions do not, which is a property of the *action*
 *    rather than of the endpoint that records it.
 *
 * ## Price is an integer, and that is enforced here rather than downstream
 *
 * CLAUDE.md's absolute prohibitions include "float money". `priceMinor` is
 * `MinorUnitsSchema` (`z.int()`), so `19.99` is a 400 with a field error and
 * never a row rounded to 20 — the boundary refuses it rather than the database
 * silently truncating. The column is `bigint` for the same reason: a currency
 * with no minor unit (JPY, KRW) puts the whole price in the integer, and a
 * `int4` ceiling of about 21 million yen is a limit nobody intended to set.
 *
 * ## What is deliberately *not* here
 *
 * **No rating aggregate.** `product_stats.rates` counts how many times somebody
 * rated a product, because `HOME-6` asks for "ratings … per product … over
 * time". The *average* a card renders is a review aggregate and belongs to P22
 * (`REV-1`), which owns the "hidden below threshold" rule — two averages
 * computed in two places would eventually disagree in public.
 *
 * **No like/unlike toggle.** Feature map §6 says "Like CRUD", which implies a
 * like can be taken back, and PDD §7 step 4 describes card actions as writes to
 * an append-only log. P20 implements the log; the durable "has this person
 * liked this" is a P22 collection. Recorded as PRD §12 question 58.
 */

import { z } from 'zod';
import { VenueKindSchema } from './event-occasions.js';
import { MAX_PAGE_SIZE } from './pagination.js';
import { PublicPermitSchema } from './product-permits.js';
import {
  ProductSpecSchema,
  ProductSpecValuesSchema,
  type ProductTypeKind,
} from './product-specs.js';
import { ProductServiceTermsSchema } from './product-service-terms.js';
import { ProductUnitPricingSchema } from './product-unit-price.js';
import { ProductVariantAxesSchema, ProductVariantAxisSchema } from './product-variant-axes.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import { RatingSchema } from './reviews.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

/**
 * The lifecycle of a catalogue entry.
 *
 * Deliberately *not* `BUSINESS_STATUSES`. A listing's states carry a directory
 * meaning — `suspended` is a Trust & Safety action, `removed` is a merge into a
 * duplicate — and a product has neither. What it has instead is `archived`: a
 * product a business has stopped selling but which is still referenced by an
 * event's Theme, a gift and somebody's wishlist, so deleting the row is not an
 * option the catalogue can offer.
 *
 * `pending` exists because feature map §6 and §7 both put "Product moderation"
 * in the Super Admin column. It is reached when `product.review_required` is on
 * and left by an administrator's decision.
 */
export const PRODUCT_STATUSES = ['draft', 'pending', 'active', 'rejected', 'archived'] as const;
export const ProductStatusSchema = z.enum(PRODUCT_STATUSES);
export type ProductStatus = z.infer<typeof ProductStatusSchema>;

/** The statuses a product is reachable by the public — and rankable — at. */
export const PUBLIC_PRODUCT_STATUSES: readonly ProductStatus[] = ['active'];

/**
 * `BIZ-3`'s "stock".
 *
 * Four values rather than a boolean, because feature map §7 writes the column
 * as "stock/availability" and the three non-stocked cases call for different
 * cards: `preorder` is buyable, `out_of_stock` is not but will be, and
 * `discontinued` never will be. A boolean would collapse the last two, and the
 * gift flow (P76) has to tell them apart.
 */
export const GOODS_STOCK_STATUSES = [
  'in_stock',
  'out_of_stock',
  'preorder',
  'discontinued',
] as const;

/**
 * What a venue, a space or a court says instead of "in stock" — TASK-275
 * (`BIZ-3`, PRD §12 q1491).
 *
 * A room or a court is not stocked; it is open, filling up, fully booked or
 * closed. The words are the ones the platforms people book on already use:
 * schema.org's `ItemAvailability` (`LimitedAvailability`, `SoldOut`) is what
 * search engines read, Eventbrite and Playtomic show "Sold out" / "No slots
 * available" for a full slot, and Google Business Profile's own statuses are
 * "Temporarily closed" and "Permanently closed". Each maps to the same
 * availability class as a goods status ({@link stockAvailabilityOf}), so the
 * gift quote and the home feed judge both vocabularies by one rule.
 */
export const BOOKING_STOCK_STATUSES = [
  'open',
  'limited_availability',
  'fully_booked',
  'temporarily_closed',
  'opening_soon',
  'permanently_closed',
] as const;

export const STOCK_STATUSES = [...GOODS_STOCK_STATUSES, ...BOOKING_STOCK_STATUSES] as const;
export const StockStatusSchema = z.enum(STOCK_STATUSES);
export type StockStatus = z.infer<typeof StockStatusSchema>;

/**
 * What a stock status means for a buyer, whichever vocabulary it is in:
 * `available` can be bought now, `upcoming` can be bought ahead (a pre-order, a
 * venue opening soon), `paused` cannot be bought now but will be again, and
 * `gone` never will.
 */
export type StockAvailability = 'available' | 'upcoming' | 'paused' | 'gone';

const STOCK_AVAILABILITY: Readonly<Record<StockStatus, StockAvailability>> = {
  in_stock: 'available',
  preorder: 'upcoming',
  out_of_stock: 'paused',
  discontinued: 'gone',
  open: 'available',
  limited_availability: 'available',
  opening_soon: 'upcoming',
  fully_booked: 'paused',
  temporarily_closed: 'paused',
  permanently_closed: 'gone',
};

export function stockAvailabilityOf(status: StockStatus): StockAvailability {
  return STOCK_AVAILABILITY[status];
}

/** A status a gift may be bought for: available now or bookable ahead. */
export function stockGiftable(status: StockStatus): boolean {
  const availability = stockAvailabilityOf(status);
  return availability === 'available' || availability === 'upcoming';
}

/**
 * The stock statuses the masonry home feed leaves out (`HOME-1`).
 *
 * `discontinued` and `permanently_closed` never come back, so a card for them
 * is a dead end. An `out_of_stock` product or a fully booked court stays: it
 * will be back, and the card says so.
 */
export const FEED_HIDDEN_STOCK_STATUSES: readonly StockStatus[] = STOCK_STATUSES.filter(
  (status) => stockAvailabilityOf(status) === 'gone',
);

/**
 * The top-level categories whose products are booked rather than stocked
 * (TASK-275): Yelp's Active Life (courts, gyms, lanes), Event Planning &
 * Services (venues, rooms) and Hotels & Travel. A product filed under one is
 * offered the booking statuses first; any status stays valid everywhere.
 */
export const BOOKING_CATEGORY_ROOTS: readonly string[] = [
  'sports-recreation',
  'events-venues',
  'hotels-lodging',
];

export type StockVocabulary = 'goods' | 'booking';

export const STOCK_VOCABULARIES: Readonly<Record<StockVocabulary, readonly StockStatus[]>> = {
  goods: GOODS_STOCK_STATUSES,
  booking: BOOKING_STOCK_STATUSES,
};

/** The vocabulary a product filed under this root is offered; no root is goods. */
export function stockVocabularyOfRoot(rootSlug: string | null): StockVocabulary {
  return rootSlug !== null && BOOKING_CATEGORY_ROOTS.includes(rootSlug) ? 'booking' : 'goods';
}

/**
 * The vocabulary a product is offered, by its category root and its product
 * type's kind (TASK-296 · `BIZ-12` E): a service — a haircut filed under
 * Beauty & Spas, an oil change under Automotive — is booked, never stocked,
 * whatever its root; anything else follows the root (q1491).
 */
export function stockVocabularyFor(
  rootSlug: string | null,
  kind: ProductTypeKind | null | undefined,
): StockVocabulary {
  return kind === 'service' ? 'booking' : stockVocabularyOfRoot(rootSlug);
}

/** Which vocabulary a status belongs to. */
export function stockVocabularyOf(status: StockStatus): StockVocabulary {
  return (BOOKING_STOCK_STATUSES as readonly StockStatus[]).includes(status) ? 'booking' : 'goods';
}

/**
 * The same meaning in the other vocabulary: a court moved under Active Life
 * that was "In stock" is offered "Open", one "Discontinued" is offered
 * "Permanently closed". A status already in the vocabulary is kept.
 */
export function stockStatusInVocabulary(
  status: StockStatus,
  vocabulary: StockVocabulary,
): StockStatus {
  const statuses = STOCK_VOCABULARIES[vocabulary];
  if (statuses.includes(status)) return status;
  const availability = stockAvailabilityOf(status);
  return statuses.find((candidate) => stockAvailabilityOf(candidate) === availability) ?? status;
}

/**
 * `HOME-2`'s two icons and `HOME-3`'s five meatball entries, as one closed set.
 *
 * PDD §7 step 4 names `like|wishlist|rate|gift|create_event` and feature map §6
 * adds the two card icons, `share` and `visit`. They are one vocabulary because
 * they are one log and one counter row: `HOME-6` asks for "likes/wishlists/
 * ratings/gifts/events" per product, and the masonry score in PDD §7 reads
 * `likes + wishlists + events` from the same place.
 *
 * **Recording an action is not performing it.** P20 owns the log and the
 * counters; the effects belong to the modules that own them — a wishlist is a
 * P22 collection, a rating is a P22 review, `create_event` is P23's pre-filled
 * draft, and `gift` is P76's Stripe flow.
 */
export const PRODUCT_ACTION_TYPES = [
  'like',
  'wishlist',
  'rate',
  'gift',
  'create_event',
  'share',
  'visit',
] as const;
export const ProductActionTypeSchema = z.enum(PRODUCT_ACTION_TYPES);
export type ProductActionType = z.infer<typeof ProductActionTypeSchema>;

/**
 * Narrow an arbitrary string to a `ProductActionType` without throwing.
 *
 * The reader side of the closed vocabulary: the aggregate job reads `type` back
 * out of Cassandra, where it is a `text` column written by whichever deployment
 * was running at the time, and a value this build does not know about has to be
 * skippable rather than fatal.
 */
export function isProductActionType(value: string): value is ProductActionType {
  return (PRODUCT_ACTION_TYPES as readonly string[]).includes(value);
}

/**
 * The two log types that record a toggle being taken back (q1292).
 *
 * Like and Wishlist are toggles, and `product_action_log` keeps a row per
 * change, so an un-like is a row too. They are **not** `ProductActionType`s:
 * nobody sends them to `POST /products/:id/actions`, and they move no
 * `product_stats` tap total — `isProductActionType` refuses them, which is what
 * makes the roll-up skip them.
 */
export const PRODUCT_REVERSAL_LOG_TYPES = { like: 'unlike', wishlist: 'unwishlist' } as const;
export type ProductReversalLogType =
  (typeof PRODUCT_REVERSAL_LOG_TYPES)[keyof typeof PRODUCT_REVERSAL_LOG_TYPES];

/** Whether this action carries a rating. True of `rate` and of nothing else. */
export function productActionRequiresRating(type: ProductActionType): boolean {
  return type === 'rate';
}

/*
 * ---------------------------------------------------------------------------
 * URL moderation — feature map §6 ("URL moderation, click tracking"), §7
 * ---------------------------------------------------------------------------
 */

/**
 * What a product's "Visit Site" target must satisfy.
 *
 * The shape of the `product.url_policy` config row. Two halves with different
 * arguments:
 *
 * - `allowedSchemes` ships as `['https']`. That is a *security posture* rather
 *   than a product decision — an `http` product link is a downgrade a card
 *   should not offer, and a `javascript:` or `data:` one is an attack the
 *   moment it reaches an anchor — so it has a default, like
 *   `moderation.media_review_required`.
 * - `blockedHosts` ships **empty**. No document names a single host, and
 *   inventing one would be shipping an editorial decision as behaviour. The
 *   gate is real and the list is an administrator's, the same arrangement
 *   `business.highlight_keys` records.
 */
export const ProductUrlPolicySchema = z
  .object({
    /** Lower-case, without the colon: `https`, `http`. */
    allowedSchemes: z.array(z.string().trim().toLowerCase().min(2).max(20)).min(1).max(10),
    /** Hostnames. A host equal to one of these, or a subdomain of it, is refused. */
    blockedHosts: z.array(z.string().trim().toLowerCase().min(1).max(253)).max(10_000),
  })
  .strict();
export type ProductUrlPolicy = z.infer<typeof ProductUrlPolicySchema>;

/**
 * Does this URL pass the policy?
 *
 * Parsed with `URL` rather than matched with a regular expression, so the host
 * compared against the block-list is the host a browser would navigate to — the
 * whole class of bug where `https://evil.test\@good.test/` reads one way to a
 * pattern and another to the browser.
 *
 * **A subdomain of a blocked host is blocked.** Blocking `example.test` and
 * leaving `shop.example.test` reachable would make the list decorative. The
 * check is on a label boundary, so blocking `example.test` does not also block
 * `notexample.test`.
 *
 * Anything that does not parse is refused: this is the one function standing
 * between an administrator's list and a link on a public card, and "I could not
 * tell" has to mean no.
 */
export function isProductUrlAllowed(url: string, policy: ProductUrlPolicy): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  const scheme = parsed.protocol.replace(/:$/u, '').toLowerCase();
  if (!policy.allowedSchemes.includes(scheme)) return false;

  const host = parsed.hostname.toLowerCase().replace(/\.$/u, '');
  if (host.length === 0) return false;

  return !policy.blockedHosts.some((blocked) => {
    const target = blocked.replace(/^\.+|\.+$/gu, '');
    return target.length > 0 && (host === target || host.endsWith(`.${target}`));
  });
}

/*
 * ---------------------------------------------------------------------------
 * The row
 * ---------------------------------------------------------------------------
 */

/**
 * One combination of a product's variant axes, as a read carries it — TASK-294
 * (`BIZ-12` C, PDD §8.15 C). Only `active` combinations are read; an archived
 * one (its option left an axis) stays in the table for the gifts that name it.
 */
export const ProductVariantSchema = z
  .object({
    id: IdSchema,
    /** One value per axis, in axis order. */
    options: z.array(z.string()),
    sku: z.string().nullable(),
    /** Integer minor units; null while the business has not priced it. */
    priceMinor: MinorUnitsSchema.nullable(),
    stockStatus: StockStatusSchema,
    imageId: IdSchema.nullable(),
  })
  .strict();
export type ProductVariant = z.infer<typeof ProductVariantSchema>;

/** A SKU's length: Lazada's seller SKU and Shopee's `model_sku` both stay well inside it. */
export const VARIANT_SKU_MAX = 64;

/**
 * One combination as the dashboard writes it (TASK-294). `options` names the
 * combination; a combination the axes generate but the write leaves out keeps
 * what it had (or starts unpriced), so a write may send only the rows it changes.
 */
export const ProductVariantWriteSchema = z
  .object({
    options: z.array(z.string().trim().min(1)).min(1),
    sku: z.string().trim().max(VARIANT_SKU_MAX).nullish(),
    priceMinor: MinorUnitsSchema.nonnegative().nullish(),
    stockStatus: StockStatusSchema.optional(),
    imageId: IdSchema.nullish(),
  })
  .strict();
export type ProductVariantWrite = z.infer<typeof ProductVariantWriteSchema>;

/** A product as an API response renders it. */
export const ProductSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    /** Integer minor units. Never a float — see the file header. */
    priceMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema,
    categoryId: IdSchema.nullable(),
    tags: z.array(z.string()),
    /** Media ids, in the order the card shows them. The first is the masonry image. */
    images: z.array(IdSchema),
    stockStatus: StockStatusSchema,
    /** `HOME-2`'s Visit Site target. Null falls back to the listing's website. */
    url: z.url().nullable(),
    featured: z.boolean(),
    status: ProductStatusSchema,
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    /**
     * TASK-292 (`BIZ-12`, PDD §8.15): the product type picked after the
     * category, and its answered specifications in field order. Present on a
     * single product's read; a list leaves both out.
     */
    productTypeId: IdSchema.nullable().optional(),
    specs: z.array(ProductSpecSchema).optional(),
    /** TASK-293: how much one item holds and the amount priced per; null when not given. */
    unitPricing: ProductUnitPricingSchema.nullable().optional(),
    /**
     * TASK-294: the variant axes (at most two) and the active combinations. With
     * variants, `priceMinor` is the lowest active variant's ("from ₱X") and
     * `stockStatus` is available while any combination is. Single reads only.
     */
    variantAxes: ProductVariantAxesSchema.optional(),
    variants: z.array(ProductVariantSchema).optional(),
    /**
     * TASK-295 (PDD §8.15 D): the approved, unexpired permits the product's type
     * lists — seller and product level — as a shopper sees them: kind, number,
     * issuer, never a proof. The public single read only.
     */
    permits: z.array(PublicPermitSchema).optional(),
    /**
     * TASK-296 (PDD §8.15 E): a service's duration and price type; null for a
     * product that is not a service (or one not yet given them). Single reads only.
     */
    serviceTerms: ProductServiceTermsSchema.nullable().optional(),
  })
  .strict();
export type Product = z.infer<typeof ProductSchema>;

/**
 * What a caller may write.
 *
 * Every field optional, because a product is edited a field at a time — the
 * `BusinessWriteSchema` arrangement, and for the same reasons: lengths are
 * configuration, which a static schema cannot check, and `.omit()`-ing the
 * response schema would silently admit whatever it gains next.
 *
 * **Four columns are absent and none by oversight.** `slug` is derived from the
 * name; `featured` has its own entitlement-gated route (`masonry.featured.buy`)
 * because it is a capability a plan sells; `status` moves through moderation and
 * archival decisions; and the counters are not writable at all. A `PATCH` that
 * could set `featured` would be the paid placement with nothing paid.
 */
export const ProductWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(500).optional(),
    description: z.string().trim().max(20_000).nullish(),
    priceMinor: MinorUnitsSchema.nonnegative().nullish(),
    currency: CurrencyCodeSchema.optional(),
    categoryId: IdSchema.nullish(),
    tags: z.array(z.string().trim().min(1).max(60)).max(100).optional(),
    images: z.array(IdSchema).max(100).optional(),
    stockStatus: StockStatusSchema.optional(),
    url: z.url().max(500).nullish(),
    /** TASK-292: one of the types offered for the category; null clears it and its answers. */
    productTypeId: IdSchema.nullish(),
    /** TASK-292: the type's answers, replacing the product's whole set. */
    specs: ProductSpecValuesSchema.optional(),
    /** TASK-293: "Contains" and "Price per"; null removes the unit price. */
    unitPricing: ProductUnitPricingSchema.nullish(),
    /**
     * TASK-294: the variant axes; `[]` or null removes the variants. Not capped
     * here: a third axis is the API's 422 `too_many_variant_axes`, a rule a
     * person reads, rather than a shape error.
     */
    variantAxes: z.array(ProductVariantAxisSchema).nullish(),
    /** TASK-294: the combinations' price, stock, SKU and photo. */
    variants: z.array(ProductVariantWriteSchema).optional(),
    /**
     * TASK-296: a service's duration and price type; null removes them. Only a
     * service-kind type takes them; the price rule is `validateServiceTerms`.
     */
    serviceTerms: ProductServiceTermsSchema.nullish(),
  })
  .strict();
export type ProductWrite = z.infer<typeof ProductWriteSchema>;

/**
 * The masonry card, and one Theme-search hit (`HOME-2`, `EVT-5`).
 *
 * Fixed here rather than assembled per surface because three clients render it
 * — `apps/web`'s feed, `apps/mobile`'s feed and the event form's Theme picker.
 *
 * P20 expected P21 to move the search behind it onto `product_index`. **P21
 * decided not to**, and the reason is in `ProductSearchQuerySchema` below.
 */
export const ProductSummarySchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    businessName: z.string(),
    slug: z.string(),
    name: z.string(),
    priceMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema,
    /** The first media id, or null for a product with no photo yet. */
    imageId: IdSchema.nullable(),
    stockStatus: StockStatusSchema,
    featured: z.boolean(),
    /** TASK-293: present when the product states a unit price (catalogue grid). */
    unitPricing: ProductUnitPricingSchema.nullable().optional(),
    /**
     * TASK-294: true when the product is sold in variants; `priceMinor` is then
     * the lowest active variant's, which a card shows as "from ₱X".
     */
    hasVariants: z.boolean().optional(),
    /** TASK-296: present for a service, so a card shows "from ₱X" or a range. */
    serviceTerms: ProductServiceTermsSchema.nullable().optional(),
  })
  .strict();
export type ProductSummary = z.infer<typeof ProductSummarySchema>;

/*
 * ---------------------------------------------------------------------------
 * Card actions and counters
 * ---------------------------------------------------------------------------
 */

/**
 * One card action, as the client sends it.
 *
 * The `rate`/`rating` pairing is enforced in **both** directions. A `rate` with
 * no number is a rating of nothing, and a `like` carrying one is a client that
 * has confused two actions — accepting it would put a number in the log that
 * no reader knows how to interpret.
 */
export const ProductActionSchema = z
  .object({
    type: ProductActionTypeSchema,
    // The scale is `review.rating_scale_max`, a config row the API checks; the
    // schema holds only the bounds no configured scale can leave (q1292).
    rating: RatingSchema.optional(),
  })
  .strict()
  .refine((input) => productActionRequiresRating(input.type) === (input.rating !== undefined), {
    message: 'A rate action carries a rating, and no other action carries one',
    path: ['rating'],
  });
export type ProductAction = z.infer<typeof ProductActionSchema>;

/**
 * The aggregate counters (`HOME-6`, and PDD §7's engagement term).
 *
 * One field per action type, rather than a map keyed by type. The masonry score
 * reads `likes + wishlists + create_events` on every ranked row, and a `jsonb`
 * blob would be an expression per row where columns are a sum; the closed
 * vocabulary above is what makes the column list safe to fix, and
 * `PRODUCT_STAT_FIELDS` below is what keeps the two exhaustive.
 */
export const ProductStatsSchema = z
  .object({
    productId: IdSchema,
    likes: z.int().nonnegative(),
    wishlists: z.int().nonnegative(),
    rates: z.int().nonnegative(),
    gifts: z.int().nonnegative(),
    createEvents: z.int().nonnegative(),
    shares: z.int().nonnegative(),
    visits: z.int().nonnegative(),
    /** When the debounced aggregate last ran. Null until it has. */
    lastAggregatedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ProductStats = z.infer<typeof ProductStatsSchema>;

/**
 * The counter each action type increments.
 *
 * Typed as a **total** record over `ProductActionType` whose values are
 * `keyof ProductStats`, so adding a card action without a counter — or
 * misspelling one — is a compile error rather than an aggregate job that
 * silently drops a column. The `FEATURE_KEY_META` arrangement.
 *
 * These are the wire field names; `apps/api` maps them to the snake-case
 * columns, as it does for every other row.
 */
export const PRODUCT_STAT_FIELDS = {
  like: 'likes',
  wishlist: 'wishlists',
  rate: 'rates',
  gift: 'gifts',
  create_event: 'createEvents',
  share: 'shares',
  visit: 'visits',
} as const satisfies Record<ProductActionType, keyof ProductStats>;

/** The counter one action type increments. */
export type ProductStatField = (typeof PRODUCT_STAT_FIELDS)[ProductActionType];

/*
 * ---------------------------------------------------------------------------
 * Like, Wishlist and Rate as the viewer's own state (q1292)
 * ---------------------------------------------------------------------------
 */

/**
 * `PUT /products/:id/rating` — the caller's one rating of a product.
 *
 * An upsert of their review, as the card's Rate always was; the scale is
 * `review.rating_scale_max`, checked by the API.
 */
export const ProductRatingWriteSchema = z.object({ rating: RatingSchema }).strict();
export type ProductRatingWrite = z.infer<typeof ProductRatingWriteSchema>;

/** What `PUT|DELETE /products/:id/like` answers: the state after the call, and the people count. */
export const ProductLikeResultSchema = z
  .object({ liked: z.boolean(), likeCount: z.int().nonnegative() })
  .strict();
export type ProductLikeResult = z.infer<typeof ProductLikeResultSchema>;

/** What `PUT|DELETE /products/:id/wishlist` answers. */
export const ProductWishlistResultSchema = z
  .object({ wished: z.boolean(), wishlistCount: z.int().nonnegative() })
  .strict();
export type ProductWishlistResult = z.infer<typeof ProductWishlistResultSchema>;

/** What `PUT /products/:id/rating` answers. */
export const ProductRatingResultSchema = z.object({ myRating: RatingSchema }).strict();
export type ProductRatingResult = z.infer<typeof ProductRatingResultSchema>;

/** One product's state for the signed-in viewer. `myRating` is null until they rate it. */
export const ProductViewerStateSchema = z
  .object({
    productId: IdSchema,
    liked: z.boolean(),
    wished: z.boolean(),
    myRating: RatingSchema.nullable(),
  })
  .strict();
export type ProductViewerState = z.infer<typeof ProductViewerStateSchema>;

/**
 * How many ids one `GET /products/viewer-state` call takes: a feed page's worth,
 * so a page is one call.
 */
export const PRODUCT_VIEWER_STATE_MAX_IDS = MAX_PAGE_SIZE;

/**
 * `GET /products/viewer-state?ids=…` — one row per requested id, in the order
 * asked, and the rating scale the stars draw.
 */
export const ProductViewerStatePageSchema = z
  .object({
    items: z.array(ProductViewerStateSchema).max(PRODUCT_VIEWER_STATE_MAX_IDS),
    ratingScaleMax: RatingSchema,
  })
  .strict();
export type ProductViewerStatePage = z.infer<typeof ProductViewerStatePageSchema>;

/** TASK-296 · a service's Book: whether the listing takes appointments, and its address. */
export const ProductBookingSchema = z
  .object({
    takesAppointments: z.boolean(),
    businessSlug: z.string(),
  })
  .strict();
export type ProductBooking = z.infer<typeof ProductBookingSchema>;

/**
 * The fields `GET /products/:id` adds to the product (q1292).
 *
 * `likeCount` and `wishlistCount` are **people** — the rows in `product_likes`
 * and the distinct owners of a Wishlist holding it — not the `product_stats`
 * tap totals. The three viewer fields are present only when the request is
 * signed in; a visitor gets none rather than three falses.
 */
export const ProductViewFieldsSchema = z.object({
  likeCount: z.int().nonnegative(),
  wishlistCount: z.int().nonnegative(),
  ratingScaleMax: RatingSchema,
  liked: z.boolean().optional(),
  wished: z.boolean().optional(),
  myRating: RatingSchema.nullable().optional(),
  /** TASK-251b (q1479): the listing is a venue; decides Host a Party / Get a Friendly Game Going. */
  venueKind: VenueKindSchema.optional(),
  /**
   * TASK-296 (PDD §8.15 E): for a service, where Book goes. `takesAppointments`
   * is the listing's Book button's own rule (`resolveBusinessActions`: the
   * `appointments` attribute declared); the book page (`/biz/:slug/book`) asks
   * the business's appointment mode as its second gate, as the listing's does.
   * Absent for a product that is not a service.
   */
  booking: ProductBookingSchema.optional(),
});
export type ProductViewFields = z.infer<typeof ProductViewFieldsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Theme search — `BIZ-3` ("feeds … Theme search"), `EVT-5`
 * ---------------------------------------------------------------------------
 */

/**
 * What the Theme search narrows by.
 *
 * Fixed here rather than in `apps/api` because P43 calls it from the event
 * form, so the query shape belongs to both sides of that boundary.
 *
 * ## It stays on Postgres, and that is P21's decision rather than an omission
 *
 * P20 wrote that P21 would replace the implementation behind it with
 * `product_index`. P21 did build that index — and left this one alone.
 *
 * The Theme picker is a *form control*: a business adds a product and then
 * looks for it as a theme seconds later, and the event form's "more products
 * from this venue" is a lookup within one listing rather than a discovery
 * query. Both need read-your-writes, which an index fed by an at-least-once
 * event bus cannot promise — a product missing from the picker that created it
 * reads as a bug in the form, not as a stale index.
 *
 * `SRCH-1`'s product search is `GET /search?types=product`, which is
 * `product_index` and is where ranking, geo, filters and sponsored slots live.
 * Two callers, two consistency requirements, two implementations — deliberately.
 * ADR-028 and PRD §12 question 66.
 *
 * `businessId` is how the event form offers "more products from this venue",
 * and `categoryId` is how `HOME-4`'s pre-filled draft narrows to the Theme's
 * own category.
 */
export const ProductSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(200).optional(),
    businessId: IdSchema.optional(),
    categoryId: IdSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
    featuredOnly: z.boolean().optional(),
    limit: z.int().min(1).max(100).optional(),
    offset: z.int().min(0).optional(),
  })
  .strict();
export type ProductSearchQuery = z.infer<typeof ProductSearchQuerySchema>;

export const ProductSearchResultSchema = z
  .object({ items: z.array(ProductSummarySchema), hasMore: z.boolean() })
  .strict();
export type ProductSearchResult = z.infer<typeof ProductSearchResultSchema>;

/**
 * What `POST /products/:id/actions` answers (`ProductActionResponse`): the
 * action recorded, and — for a `visit` — the moderated URL to open (TASK-180).
 */
export const ProductActionResultSchema = z
  .object({
    recorded: z.boolean(),
    type: ProductActionTypeSchema,
    url: z.string().optional(),
  })
  .strict();
export type ProductActionResult = z.infer<typeof ProductActionResultSchema>;
