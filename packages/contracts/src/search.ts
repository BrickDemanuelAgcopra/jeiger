/**
 * Search — `SRCH-1`, `SRCH-3`, `SRCH-5`, and the data half of `BIZ-6`
 * (PDD §11, §5.1 OpenSearch; feature map §5, §40 Discovery).
 *
 * The query a caller sends, the card a result renders as, the filter panel the
 * client draws, and the four administrator-owned rules behind all of it. The
 * *documents* are not here: an index mapping is an `apps/api` concern that no
 * client ever sees, and putting it in the shared package would make every
 * mapping change a wire-contract change.
 *
 * Three things in this file are **rules** rather than shapes, for the reason
 * `evaluateOpenState` and `isProductUrlAllowed` are:
 *
 *  - **`attributeFieldPath`** — where a taxonomy attribute lands in a document.
 *    The indexer writes it and the query builder reads it; a derivation living
 *    in one of them is a filter that silently matches nothing the first time
 *    they disagree.
 *  - **`featuredSlotMatches` / `rankFeaturedSlots`** — `SRCH-5`'s editorial
 *    slots. The Super Admin previewing which slots a query would pin and the
 *    API actually pinning them have to apply the identical rule.
 *  - **`normaliseSearchText`** — one spelling of "the same query", used by slot
 *    matching and by the query-analytics key. Two spellings would split one
 *    popular search across two rows in the dashboard.
 *
 * ## What is deliberately *not* here
 *
 * **No ranking weights.** `SRCH-4` ("personalized ranking with admin-tunable
 * weights") is P83, and `CONFIG_KEYS_WITHOUT_DEFAULT` already refuses to invent
 * numbers of that kind. `SearchSort` offers relevance, distance, rating,
 * recency and price, and `SRCH-5`'s sponsored results are *pinned* rather than
 * weighted — a boost factor would be exactly the undocumented number the
 * catalogue rule exists to keep out.
 *
 * **No semantic search, no suggestions, no trending.** All of `SRCH-2`, and all
 * of it in `search-semantic.ts` since P83b — the blend, the embedded text, the
 * natural-language parse, the suggestion and trending shapes. `SearchVectorSchema`
 * below stays here because it is a property of the *index*: it decides whether
 * the mapping carries a `knn_vector` field and how wide it is, which is why
 * changing it needs a rebuild while every query-side switch is live on the next
 * search.
 */

import { z } from 'zod';
import { AdTrackingSchema } from './ad-tracking.js';
import { BUSINESS_OFFERING_COUNT } from './derived-text.js';
import { CertifiedProgramBadgeSchema } from './certified-partners.js';
import { CoordinatesSchema } from './geo.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import { OpenStateNameSchema } from './business-hours.js';
import { PriceLevelSchema } from './business.js';
import {
  AttributeFilterControlSchema,
  type AttributeFilterMapping,
  type AttributeWithOptions,
} from './taxonomy.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

/**
 * The five indexes PDD §5.1 names, as the caller's word for "what am I looking
 * for".
 *
 * Identical to `apps/api`'s `SearchIndex`, and deliberately so: a client asking
 * for `type=business` and an index called `business_index` being two different
 * vocabularies would need a mapping table that exists only to be got wrong.
 * `people` is `DATE-2`'s candidate index — catalogued here because the mapping
 * ships in P21 and the indexer maintains it like the other four, and absent
 * from `PUBLIC_SEARCH_TYPES` because a dating profile is not a directory entry.
 */
export const SEARCH_ENTITY_TYPES = ['business', 'product', 'group', 'event', 'people'] as const;
export const SearchEntityTypeSchema = z.enum(SEARCH_ENTITY_TYPES);

/**
 * The four types `/search` may ever return.
 *
 * `people` is left out *in code* rather than by a config row (P65, ADR-073):
 * `search.index_rules.people` decides whether the candidate index is
 * maintained, and a switch that also decided whether dating profiles answer a
 * public keyword search would be one administrator click from a privacy
 * failure. The candidate index is read through `modules/dating` alone.
 */
export const PUBLIC_SEARCH_TYPES = [
  'business',
  'product',
  'group',
  'event',
] as const satisfies readonly SearchEntityType[];

/**
 * Narrow an arbitrary string to a `SearchEntityType` without throwing.
 *
 * Added by P22, whose `review.created` handler reads an entity type out of an
 * event payload: `REVIEW_ENTITY_TYPES` and this list overlap without being the
 * same set — a profile is indexed and not reviewable, a group is reviewable and
 * not indexed until P42 — so the CDC consumer has to ask rather than assume.
 */
export function isSearchEntityType(value: string): value is SearchEntityType {
  return (SEARCH_ENTITY_TYPES as readonly string[]).includes(value);
}
export type SearchEntityType = z.infer<typeof SearchEntityTypeSchema>;

/**
 * How results are ordered.
 *
 * `relevance` is the text score and nothing else — see the header. The other
 * five are orderings over a single indexed field, which is what makes them
 * describable without a weight: a caller who asks for `distance` is not asking
 * for "relevance with distance mixed in", they are asking for the nearest.
 */
export const SEARCH_SORTS = [
  'relevance',
  'distance',
  'rating',
  'newest',
  'price_asc',
  'price_desc',
] as const;
export const SearchSortSchema = z.enum(SEARCH_SORTS);
export type SearchSort = z.infer<typeof SearchSortSchema>;

/** Feature map §5's "online/in-person" filter, with the third case events have. */
export const EVENT_FORMATS = ['online', 'in_person', 'hybrid'] as const;
export const EventFormatSchema = z.enum(EVENT_FORMATS);
export type EventFormat = z.infer<typeof EventFormatSchema>;

/**
 * Feature map §5's "time of day" filter.
 *
 * The four names are fixed here because they are a closed vocabulary a client
 * renders as four checkboxes. **Their boundaries are not**: no document states
 * when "evening" begins, and hard-coding 17:00 would ship an editorial decision
 * as behaviour. They live in `search.time_of_day_bands`, and `timeOfDayBandOf`
 * below is the pure matcher both the indexer's fixtures and the query builder
 * use. PRD §12 question 64.
 */
export const TIME_OF_DAY_BANDS = ['morning', 'afternoon', 'evening', 'night'] as const;
export const TimeOfDayBandSchema = z.enum(TIME_OF_DAY_BANDS);
export type TimeOfDayBand = z.infer<typeof TimeOfDayBandSchema>;

/*
 * ---------------------------------------------------------------------------
 * Text normalisation
 * ---------------------------------------------------------------------------
 */

/**
 * One spelling of "the same query".
 *
 * Case-folded, trimmed, inner whitespace collapsed, and nothing else — no stop
 * words, no stemming. Those are analyzer concerns and belong to the index,
 * which sees the raw string; this is only used where two queries have to be
 * recognised as *the same key*: an editorial slot's `query` column, and the
 * `search_query_stats` row the admin dashboard counts. Stemming here would
 * merge "coffee" and "coffees" in the dashboard while the index kept them
 * apart, which is a report that does not describe the system it reports on.
 */
export function normaliseSearchText(text: string): string {
  return text.trim().toLowerCase().replaceAll(/\s+/gu, ' ');
}

/*
 * ---------------------------------------------------------------------------
 * Taxonomy-driven filters — feature map §5 ("Filter definitions mapped to
 * attributes"), PDD §11
 * ---------------------------------------------------------------------------
 */

/**
 * The three buckets an attribute's value is indexed under.
 *
 * A bucket per `AttributeFilterKind`, so one dynamic template per bucket covers
 * every attribute an administrator will ever add — which is the whole of PDD
 * §11's "filters map from attributes/options at indexing time so admin-added
 * attributes become filterable without code changes". Without the buckets, a
 * new attribute would need a new mapping and therefore a deployment.
 */
export const ATTRIBUTE_FIELD_BUCKETS = {
  boolean: 'bool',
  terms: 'terms',
  range: 'number',
} as const satisfies Record<AttributeFilterMapping['kind'], string>;

/** The object the three buckets hang off, in every document. */
export const ATTRIBUTE_FIELD_ROOT = 'attributes';

/**
 * The leaf name one attribute is indexed under.
 *
 * `filterMapping.field` may contain dots — its own schema allows
 * `[a-z0-9][a-z0-9_.]*` so an administrator can write `parking.street` — and a
 * dot in an OpenSearch field name creates a *nested object*, which the
 * `attributes.terms.*` dynamic template would then miss (`*` matches one path
 * segment). Folding to `_` keeps every attribute exactly three segments deep.
 */
export function attributeFieldLeaf(field: string): string {
  return field.replaceAll('.', '_');
}

/** `attributes.bool.wifi` — the indexed path, and the path a filter names. */
export function attributeFieldPath(mapping: AttributeFilterMapping): string {
  return `${ATTRIBUTE_FIELD_ROOT}.${ATTRIBUTE_FIELD_BUCKETS[mapping.kind]}.${attributeFieldLeaf(mapping.field)}`;
}

/**
 * What a caller may say about one attribute.
 *
 * The three shapes are the three `AttributeFilterKind`s, and the union is
 * resolved by the *attribute's* catalogued kind rather than by the value: a
 * `true` sent for a `terms` attribute is a caller confusing two filters, and
 * the query builder refuses it rather than guessing. A range with neither bound
 * is refused because it is a filter that filters nothing while looking like one.
 */
export const AttributeRangeFilterSchema = z
  .object({ min: z.number().optional(), max: z.number().optional() })
  .strict()
  .refine((range) => range.min !== undefined || range.max !== undefined, {
    message: 'A range filter states at least one bound',
  });
export type AttributeRangeFilter = z.infer<typeof AttributeRangeFilterSchema>;

export const AttributeFilterValueSchema = z.union([
  z.boolean(),
  z.array(z.string().trim().min(1).max(120)).min(1).max(50),
  AttributeRangeFilterSchema,
]);
export type AttributeFilterValue = z.infer<typeof AttributeFilterValueSchema>;

/**
 * Keyed by the attribute's `filterMapping.field`, never by its id.
 *
 * The field is the attribute's stated contract with search (`taxonomy.ts`), and
 * it is what survives an attribute being rebuilt: a URL somebody bookmarked
 * with `?attributes[wifi]=true` keeps working, while a uuid in a query string
 * is a link that rots and a filter panel nobody can read.
 */
export const SearchAttributeFiltersSchema = z.record(
  z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(/^[a-z0-9][a-z0-9_.]*$/u, 'Expected an attribute filter field'),
  AttributeFilterValueSchema,
);
export type SearchAttributeFilters = z.infer<typeof SearchAttributeFiltersSchema>;

/**
 * The three buckets of one document's attribute values.
 *
 * The indexer writes this object under `attributes`; the dynamic templates in
 * the mapping give each bucket its type. Keyed by `attributeFieldLeaf`, so the
 * path a filter names and the path a document is written at are produced by the
 * same two functions.
 */
export interface SearchAttributeValues {
  readonly bool: Record<string, boolean>;
  readonly terms: Record<string, string[]>;
  readonly number: Record<string, number>;
}

/**
 * One entity's answers, as the index stores them.
 *
 * Here rather than in `apps/api` because it is the other half of
 * `attributeFieldPath`: the query builder turns a filter into a path and this
 * turns an answer into a value at that path, and a version of either living
 * apart from the other is how a filter comes to match nothing.
 *
 * **A select answer is stored as its option *key*, never its option id.** The
 * answer on the row is an id — `validateAttributeValue` requires that, so an
 * administrator renaming an option does not unset it on every listing — but a
 * filter arrives from a URL as `parking:street`, and a URL full of uuids is one
 * nobody can read, share or keep working across a rebuilt catalogue. This is
 * where the two vocabularies meet.
 *
 * **An attribute with no `filterMapping` contributes nothing.** That null is
 * the taxonomy saying "a business displays this, nobody searches on it", and
 * indexing it anyway would put a field in the document that no filter can ever
 * name.
 *
 * **A mismatched answer is dropped, not thrown on.** These values come out of
 * a `jsonb` column that an earlier build wrote and a later administrator may
 * have re-typed the attribute under; a document that could not be built because
 * one stale answer no longer parses would take a whole listing out of search.
 */
export function buildAttributeValues(
  answers: readonly { readonly attributeId: string; readonly value: unknown }[],
  attributes: readonly AttributeWithOptions[],
): SearchAttributeValues {
  const bool: Record<string, boolean> = {};
  const terms: Record<string, string[]> = {};
  const number: Record<string, number> = {};

  const byId = new Map(attributes.map((attribute) => [attribute.id, attribute]));

  for (const answer of answers) {
    const attribute = byId.get(answer.attributeId);
    if (attribute?.filterMapping == null) continue;

    const leaf = attributeFieldLeaf(attribute.filterMapping.field);

    if (attribute.filterMapping.kind === 'boolean') {
      if (typeof answer.value === 'boolean') bool[leaf] = answer.value;
      continue;
    }

    if (attribute.filterMapping.kind === 'range') {
      if (typeof answer.value === 'number' && Number.isFinite(answer.value)) {
        number[leaf] = answer.value;
      }
      continue;
    }

    const keys = optionKeysOf(attribute, answer.value);
    if (keys.length > 0) terms[leaf] = keys;
  }

  return { bool, terms, number };
}

/** Option ids on an answer → the option keys a filter names. Unknown ids are dropped. */
function optionKeysOf(attribute: AttributeWithOptions, value: unknown): string[] {
  const byId = new Map(attribute.options.map((option) => [option.id, option.key]));
  const ids = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];

  return ids
    .filter((id): id is string => typeof id === 'string')
    .map((id) => byId.get(id))
    .filter((key): key is string => key !== undefined);
}

/*
 * ---------------------------------------------------------------------------
 * Attribute filters on a URL
 * ---------------------------------------------------------------------------
 */

/**
 * `?attr=wifi:true&attr=parking:street,lot&attr=capacity:20..100`
 *
 * A search has to be a **link**: shareable, bookmarkable, crawlable, and
 * cacheable by a CDN. That rules out a POST body, and a nested object does not
 * survive a query string without either a bespoke bracket syntax or a blob of
 * JSON nobody can read or edit by hand.
 *
 * So one repeated parameter with a small, closed syntax, defined here rather
 * than in `apps/api` because three clients build these URLs and the server
 * parses them — the same reason `SearchQuery` itself is here.
 *
 * **The value is not interpreted here.** `field:true` could be a boolean or the
 * single option key `"true"`, and nothing in the string says which. The
 * attribute's *catalogued kind* says, and only the server holds the catalogue —
 * so this splits the parameter and `coerceAttributeFilter` below turns the raw
 * half into a value once the kind is known. Guessing from the text would make
 * an option somebody happened to name `true` unfilterable.
 */
export function parseAttributeParam(param: string): { field: string; raw: string } | null {
  const separator = param.indexOf(':');
  if (separator <= 0 || separator === param.length - 1) return null;

  const field = param.slice(0, separator).trim().toLowerCase();
  const raw = param.slice(separator + 1).trim();
  if (field.length === 0 || raw.length === 0) return null;
  if (!/^[a-z0-9][a-z0-9_.]*$/u.test(field)) return null;

  return { field, raw };
}

/**
 * The raw half of an `attr` parameter, read as the attribute's kind.
 *
 * `null` when the text cannot be read that way — an unparseable number, a range
 * with no bounds, a boolean that is not `true` or `false` — which the caller
 * turns into a 400 rather than a filter that silently matches everything.
 *
 * A `terms` value is comma-separated and **de-duplicated**, because
 * `parking:street,street` is a caller repeating themselves rather than asking
 * for something different, and OpenSearch would build the same query twice.
 */
export function coerceAttributeFilter(
  raw: string,
  kind: AttributeFilterMapping['kind'],
): AttributeFilterValue | null {
  if (kind === 'boolean') {
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    return null;
  }

  if (kind === 'terms') {
    const terms = [
      ...new Set(
        raw
          .split(',')
          .map((term) => term.trim())
          .filter(Boolean),
      ),
    ];
    return terms.length === 0 ? null : terms;
  }

  // `20..100`, `20..` and `..100`. A bare `20` is deliberately not a range:
  // "capacity 20" reads as an equality somebody meant, and answering it with an
  // unbounded range in one direction would be the wrong half of a guess.
  const bounds = raw.split('..');
  if (bounds.length !== 2) return null;

  const [low, high] = bounds as [string, string];
  const min = low.trim() === '' ? undefined : Number(low);
  const max = high.trim() === '' ? undefined : Number(high);

  if (min === undefined && max === undefined) return null;
  if (
    (min !== undefined && !Number.isFinite(min)) ||
    (max !== undefined && !Number.isFinite(max))
  ) {
    return null;
  }
  return { ...(min === undefined ? {} : { min }), ...(max === undefined ? {} : { max }) };
}

/** The inverse — what a client puts in the URL for a filter it has in hand. */
export function formatAttributeParam(field: string, value: AttributeFilterValue): string {
  if (typeof value === 'boolean') return `${field}:${value}`;
  if (Array.isArray(value)) return `${field}:${value.join(',')}`;
  return `${field}:${value.min ?? ''}..${value.max ?? ''}`;
}

/*
 * ---------------------------------------------------------------------------
 * The query — SRCH-1, SRCH-3
 * ---------------------------------------------------------------------------
 */

/**
 * A map viewport (`SRCH-1`'s "map search").
 *
 * `south <= north` is a rule; **east and west are not ordered**, because a
 * viewport that crosses the antimeridian has `west > east` and refusing it
 * would make the Pacific unsearchable. OpenSearch's `geo_bounding_box` reads
 * the pair the same way, so the untidy-looking case is the correct one.
 */
export const MapBoundsSchema = z
  .object({
    north: z.number().min(-90).max(90),
    south: z.number().min(-90).max(90),
    east: z.number().min(-180).max(180),
    west: z.number().min(-180).max(180),
  })
  .strict()
  .refine((bounds) => bounds.south <= bounds.north, {
    message: 'The southern edge is at or below the northern edge',
    path: ['south'],
  });
export type MapBounds = z.infer<typeof MapBoundsSchema>;

/** The `BIZ-6` badges a caller may narrow by. Kept as strings — `business.ts` owns the list. */
const BadgeFilterSchema = z.array(z.string().trim().min(1).max(60)).min(1).max(10);

export const SearchQuerySchema = z
  .object({
    /** Free text. Absent means "everything that matches the filters". */
    q: z.string().trim().min(1).max(200).optional(),
    /**
     * Which indexes to search. Absent means every type `search.index_rules`
     * enables — which is what makes `SRCH-1`'s "global" search global without
     * the client having to know what exists.
     */
    types: z.array(SearchEntityTypeSchema).min(1).max(SEARCH_ENTITY_TYPES.length).optional(),

    categoryIds: z.array(IdSchema).min(1).max(20).optional(),
    topicIds: z.array(IdSchema).min(1).max(20).optional(),

    /** A geo node (city, region, country). Resolved server-side to a point and radius. */
    locationId: IdSchema.optional(),
    /** `SRCH-1`'s near-me. The client's own position, never a country it asserts. */
    near: CoordinatesSchema.optional(),
    /** Falls back to `search.default_radius_km`; capped by `search.max_radius_km`. */
    radiusKm: z.number().positive().max(20_037).optional(),
    bounds: MapBoundsSchema.optional(),

    /* Business filters that come from `businesses` columns (feature map §5). */
    openNow: z.boolean().optional(),
    priceLevels: z.array(PriceLevelSchema).min(1).max(4).optional(),
    minRating: z.number().min(0).max(10).optional(),
    venueCapable: z.boolean().optional(),
    badges: BadgeFilterSchema.optional(),
    hasMedia: z.boolean().optional(),

    /* Event and group filters (feature map §5). */
    dateFrom: IsoDateTimeSchema.optional(),
    dateTo: IsoDateTimeSchema.optional(),
    formats: z.array(EventFormatSchema).min(1).max(EVENT_FORMATS.length).optional(),
    timesOfDay: z.array(TimeOfDayBandSchema).min(1).max(TIME_OF_DAY_BANDS.length).optional(),

    /**
     * Everything else, from the taxonomy: Wi-Fi, parking, dog-friendly, outdoor
     * seating, happy hour, accessibility and whatever an administrator adds
     * next. `TAX-3` deliberately seeds attribute *groups* and no attributes, so
     * these become real filters the moment somebody catalogues them — with no
     * code change here, which is the point.
     */
    attributes: SearchAttributeFiltersSchema.optional(),

    sort: SearchSortSchema.optional(),
    /** Opaque; `apps/api` encodes OpenSearch's `search_after` values into it. */
    cursor: z.string().min(1).max(4096).optional(),
    limit: z.int().min(1).max(100).optional(),
  })
  .strict()
  .refine((query) => query.near === undefined || query.bounds === undefined, {
    message: 'A search is either a radius around a point or a map viewport, not both',
    path: ['bounds'],
  })
  .refine(
    (query) =>
      query.sort !== 'distance' || query.near !== undefined || query.locationId !== undefined,
    { message: 'Sorting by distance needs a point to measure from', path: ['sort'] },
  )
  .refine(
    (query) =>
      query.dateFrom === undefined || query.dateTo === undefined || query.dateFrom <= query.dateTo,
    { message: 'dateFrom is at or before dateTo', path: ['dateTo'] },
  );
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

/*
 * ---------------------------------------------------------------------------
 * The result card — BIZ-6
 * ---------------------------------------------------------------------------
 */

/** The open/closed state a card renders, as the index can answer it. */
export const SearchOpenStateSchema = z
  .object({
    state: OpenStateNameSchema,
    closesAt: IsoDateTimeSchema.nullable(),
    opensAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type SearchOpenState = z.infer<typeof SearchOpenStateSchema>;

const CategoryRefSchema = z.object({ id: IdSchema, slug: z.string(), label: z.string() }).strict();

/**
 * `BIZ-6`: "result cards with rating, price, distance, open/closed, sponsored
 * label, badges, AI snippet, media".
 *
 * One shape across the five types rather than a discriminated union, with the
 * type-specific half in four optional blocks. The core is genuinely shared — a
 * business, a product, a group and an event all carry a name, categories,
 * media, a rating and a distance — and a union would mean a client rendering a
 * mixed `SRCH-1` result list switching on the type to read the fields that are
 * the same in every arm.
 *
 * `rating` and `reviewCount` are in the core because `REV-1` puts reviews on
 * every entity. They are `null`/`0` until P22 computes the aggregate — the
 * *field* is here now because the index has to carry it before the filter and
 * the sort can exist at all.
 *
 * `snippet` is `BIZ-6`'s "AI snippet". P21 could honestly produce only the
 * highlighted fragments OpenSearch returns for the matched text; **P84b
 * replaces those with the generated summary wherever there is one**, as this
 * note always said it would, rather than adding a second field — a card
 * showing both would be two summaries of the same business.
 *
 * The substitution is a *decoration* applied after the hit becomes a card, not
 * an indexed field: `business_ai_digests` is rewritten by a job on its own
 * schedule and a search document is not, so putting it in the index would mean
 * a mapping change, a rebuild, and a summary that is stale between them. One
 * batched read per page keeps `toResultCard` pure and the text current (the
 * P55 rule — the owner answers through a narrow port and the caller decorates
 * its page from it, one batch each).
 */
export const SearchResultCardSchema = z
  .object({
    entityType: SearchEntityTypeSchema,
    id: IdSchema,
    slug: z.string(),
    name: z.string(),
    description: z.string().nullable(),
    /**
     * The business's generated summary when it has one, otherwise the matched
     * fragments in index order. Empty for a filter-only query with no digest.
     */
    snippet: z.array(z.string()).max(5),

    categories: z.array(CategoryRefSchema),
    tags: z.array(z.string()),
    badges: z.array(z.string()),
    highlights: z.array(z.string()),

    rating: z.number().nullable(),
    reviewCount: z.int().nonnegative(),

    /** Media ids, first is the card image. Resolved to URLs by the caller. */
    imageIds: z.array(IdSchema),

    coordinates: CoordinatesSchema.nullable(),
    locationId: IdSchema.nullable(),
    /** Kilometres from the point the caller searched around; null without one. */
    distanceKm: z.number().nullable(),

    /** `SRCH-5`: every pinned result says so, and nothing else does. */
    sponsored: z.boolean(),
    /**
     * P79 · `ADS-1`: present on a sponsored result an *auction* placed, so the
     * client can report its click (`POST /ads/clicks`). An editorial slot has
     * none — it is not billed.
     */
    ad: AdTrackingSchema.optional(),

    business: z
      .object({
        priceLevel: PriceLevelSchema.nullable(),
        openState: SearchOpenStateSchema.nullable(),
        venueCapable: z.boolean(),
        venueCapacity: z.int().nullable(),
        claimed: z.boolean(),
        verified: z.boolean(),
        /**
         * §9's "popular offerings": the names of this listing's own products
         * that its reviewers keep mentioning, best first.
         *
         * Names rather than ids and no prices, because the card links to the
         * listing and not to a checkout — and the names are the **platform's**,
         * copied from `products.name`, never the model's rewording of them.
         * Empty for every listing with no digest, which is every listing until
         * an operator turns `ai_business_digest` on.
         */
        popularOfferings: z.array(z.string()).max(BUSINESS_OFFERING_COUNT),
        /**
         * TASK-106o · q1101: the Certified Partner programs this listing is a
         * member in good standing of, with each badge's own label. A
         * decoration like `popularOfferings` — read per page, never indexed,
         * so a suspension takes the badge off the next search. `badges` holds
         * `certified` exactly when this is non-empty.
         */
        certifiedPrograms: z.array(CertifiedProgramBadgeSchema),
      })
      .strict()
      .optional(),
    product: z
      .object({
        businessId: IdSchema,
        businessName: z.string(),
        priceMinor: MinorUnitsSchema.nullable(),
        currency: CurrencyCodeSchema,
        stockStatus: z.string(),
        featured: z.boolean(),
      })
      .strict()
      .optional(),
    /** Filled by P43. The block exists so the mapping and the card agree today. */
    event: z
      .object({
        startsAt: IsoDateTimeSchema.nullable(),
        endsAt: IsoDateTimeSchema.nullable(),
        format: EventFormatSchema.nullable(),
        groupId: IdSchema.nullable(),
      })
      .strict()
      .optional(),
    /** Filled by P42. */
    group: z
      .object({ memberCount: z.int().nonnegative(), privacy: z.string() })
      .strict()
      .optional(),
  })
  .strict();
export type SearchResultCard = z.infer<typeof SearchResultCardSchema>;

/**
 * One page of results (feature map §5's "infinite scroll").
 *
 * Cursor-paginated like every other JEIGER list, and for the sharper reason
 * here: sponsored slots are pinned to the first page only, so an offset would
 * repeat them at every scroll step.
 *
 * `total` is OpenSearch's tracked hit count and is **approximate above ten
 * thousand** — named `total` rather than `count` for that reason, and never
 * used to decide whether there is another page. `hasMore` is.
 */
export const SearchResponseSchema = z
  .object({
    items: z.array(SearchResultCardSchema),
    nextCursor: z.string().nullable(),
    hasMore: z.boolean(),
    total: z.int().nonnegative(),
  })
  .strict();
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

/*
 * ---------------------------------------------------------------------------
 * The filter panel — feature map §5 ("Filter definitions mapped to attributes")
 * ---------------------------------------------------------------------------
 */

/**
 * What the client needs to draw the filter panel, derived from the taxonomy.
 *
 * Served rather than hard-coded in each client, because the whole point of
 * `filter_mapping_json` is that an administrator adds an attribute and it
 * becomes a filter — a panel compiled into three apps would need three
 * deployments to show it.
 */
export const SearchFilterOptionSchema = z.object({ key: z.string(), label: z.string() }).strict();

export const SearchFilterDefinitionSchema = z
  .object({
    /** The key a caller puts in `SearchQuery.attributes`. */
    field: z.string(),
    label: z.string(),
    /** Which of the three shapes `AttributeFilterValue` takes for this filter. */
    kind: z.enum(['boolean', 'terms', 'range']),
    control: AttributeFilterControlSchema,
    options: z.array(SearchFilterOptionSchema),
  })
  .strict();
export type SearchFilterDefinition = z.infer<typeof SearchFilterDefinitionSchema>;

export const SearchFilterGroupSchema = z
  .object({
    key: z.string(),
    label: z.string(),
    filters: z.array(SearchFilterDefinitionSchema),
  })
  .strict();

export const SearchFilterPanelSchema = z
  .object({ groups: z.array(SearchFilterGroupSchema) })
  .strict();
export type SearchFilterPanel = z.infer<typeof SearchFilterPanelSchema>;

/*
 * ---------------------------------------------------------------------------
 * Administrator settings — feature map §5 Super Admin column
 * ---------------------------------------------------------------------------
 */

/**
 * `search.synonyms` — feature map §5's "synonyms".
 *
 * Solr format, which is what OpenSearch's `synonym_graph` filter reads:
 * `"tea, chai"` is equivalent both ways, `"ny => new york"` is a one-way
 * replacement. The format is not invented — it is the analyzer's — and stating
 * it here is what lets the admin console validate a rule before it reaches an
 * index that would reject the whole analyzer and take search down with it.
 *
 * Ships **empty**. No document names a single synonym, and seeding "restaurant,
 * eatery" would be shipping editorial copy as behaviour — the arrangement
 * `business.highlight_keys` and `ProductUrlPolicy.blockedHosts` both record.
 *
 * Changing it requires a reindex, because a `synonym_graph` filter is index
 * settings rather than a query parameter. That is a real operational cost and
 * `/admin/search/reindex` is the answer to it; PRD §12 question 65.
 */
export const SearchSynonymsSchema = z.array(
  z
    .string()
    .trim()
    .min(3)
    .max(500)
    .refine((rule) => !rule.includes('\n'), 'One rule per entry')
    .refine((rule) => rule.split('=>').length <= 2, 'A rule has at most one `=>`')
    .refine(
      (rule) =>
        rule.split('=>').every((side) => side.split(',').every((term) => term.trim().length > 0)),
      'Every term in a rule is non-empty',
    ),
);
export type SearchSynonyms = z.infer<typeof SearchSynonymsSchema>;

/**
 * `search.typo_tolerance` — feature map §5's "typo tolerance".
 *
 * Applied at **query** time (`multi_match`'s fuzziness), never in the mapping,
 * which is why — unlike synonyms — changing it takes effect on the next search
 * with no reindex.
 *
 * `minTermLength` exists because fuzziness on short words is worse than no
 * fuzziness: at two edits, "bar" matches "car", "bat" and "far". `AUTO` is
 * OpenSearch's own length-scaled setting and is the default for that reason
 * rather than a number somebody preferred.
 */
export const TypoToleranceSchema = z
  .object({
    enabled: z.boolean(),
    /** Terms shorter than this are matched exactly. */
    minTermLength: z.int().min(1).max(20),
    /** `AUTO` scales edits with term length; `0`–`2` fix it. */
    fuzziness: z.enum(['AUTO', '0', '1', '2']),
    /** Leading characters that must match exactly. 1 keeps the query cheap. */
    prefixLength: z.int().min(0).max(5),
    /** Ceiling on the terms one fuzzy term expands to. */
    maxExpansions: z.int().min(1).max(200),
  })
  .strict();
export type TypoTolerance = z.infer<typeof TypoToleranceSchema>;

/**
 * `search.index_rules` — feature map §5's "Index rules", the Super Admin half
 * of "search visibility toggles".
 *
 * Which entity types the indexer maintains — and, for the four in
 * `PUBLIC_SEARCH_TYPES`, which search will return. It is a kill switch per
 * index, not a visibility rule per document: whether *one* group is searchable
 * is the group's own setting, and the indexer learns it by being handed no
 * document for it.
 *
 * `people` ships **on** since P65 and is never searched: `DATE-2`'s candidate
 * index is not a directory — a dating profile appearing in a public keyword
 * search would be a privacy failure rather than a feature — so this row only
 * says whether the indexer maintains it for the dating engine (ADR-073).
 */
export const SearchIndexRulesSchema = z
  .object({
    business: z.boolean(),
    product: z.boolean(),
    group: z.boolean(),
    event: z.boolean(),
    people: z.boolean(),
  })
  .strict();
export type SearchIndexRules = z.infer<typeof SearchIndexRulesSchema>;

/**
 * `search.vector` — the switch behind `SRCH-2`'s semantic search.
 *
 * `infra/opensearch/index-template.runner.ts` records why there is no default
 * dimension: "inventing a mapping here would fix an embedding dimension before
 * the model that produces it has been chosen". So the field is added to the
 * mapping only when an administrator states both halves, and P83 is what
 * states them — alongside the model that justifies the number.
 *
 * The type is `knn_vector`, which is OpenSearch's; `dense_vector` is
 * Elasticsearch's name for the same idea and is not a field type this cluster
 * has. Turning it on also turns on `index.knn`, which costs memory per shard,
 * which is the other reason it is a decision rather than a default.
 */
export const SearchVectorSchema = z
  .object({
    enabled: z.boolean(),
    /** Embedding width. Null until a model is chosen; `enabled` requires it. */
    dimension: z.int().min(2).max(16_000).nullable(),
  })
  .strict()
  .refine((vector) => !vector.enabled || vector.dimension !== null, {
    message: 'A vector field needs the dimension of the model that fills it',
    path: ['dimension'],
  });
export type SearchVector = z.infer<typeof SearchVectorSchema>;

/**
 * `search.time_of_day_bands` — the boundaries behind `TIME_OF_DAY_BANDS`.
 *
 * Minutes from local midnight, `[start, end)`, and the bands are read in the
 * order they are listed with the **last** one allowed to wrap past midnight —
 * which is what "night" is. Stored rather than fixed because when evening
 * begins is a product decision that differs by market and no document states
 * it. PRD §12 question 64.
 */
export const TimeOfDayBandsSchema = z
  .object({
    morning: z.tuple([z.int().min(0).max(1440), z.int().min(0).max(1440)]),
    afternoon: z.tuple([z.int().min(0).max(1440), z.int().min(0).max(1440)]),
    evening: z.tuple([z.int().min(0).max(1440), z.int().min(0).max(1440)]),
    night: z.tuple([z.int().min(0).max(1440), z.int().min(0).max(1440)]),
  })
  .strict();
export type TimeOfDayBands = z.infer<typeof TimeOfDayBandsSchema>;

/**
 * The `[start, end)` minute ranges one band covers.
 *
 * Two ranges rather than one when the band wraps past midnight, so a caller
 * never has to special-case "night" — it asks for the ranges and gets one or
 * two. An empty band (start === end) covers nothing, which is a deliberate way
 * for an administrator to retire a band without removing it from the panel.
 */
export function timeOfDayRanges(
  bands: TimeOfDayBands,
  band: TimeOfDayBand,
): readonly (readonly [number, number])[] {
  const [start, end] = bands[band];
  if (start === end) return [];
  if (start < end) return [[start, end]];
  return [
    [start, 1440],
    [0, end],
  ];
}

/** Which band a local minute-of-day falls in, or `undefined` if none claims it. */
export function timeOfDayBandOf(
  bands: TimeOfDayBands,
  minuteOfDay: number,
): TimeOfDayBand | undefined {
  return TIME_OF_DAY_BANDS.find((band) =>
    timeOfDayRanges(bands, band).some(([start, end]) => minuteOfDay >= start && minuteOfDay < end),
  );
}

/*
 * ---------------------------------------------------------------------------
 * Editorial sponsored slots — SRCH-5, feature map §5, §40 (Discovery ▸ Featured)
 * ---------------------------------------------------------------------------
 */

/**
 * One pinned result.
 *
 * Feature map §5 splits this row three ways: the consumer *sees* a sponsored
 * result, the business *buys* one, and the Super Admin runs "ad-ranking engine,
 * **editorial featured results**". P21 implements the third; P79's `ads` module
 * implements the second, and will produce slots of this same shape from an
 * auction rather than from an administrator's decision. Which is why `sponsored`
 * on the card is a plain boolean: `SRCH-5` requires "clear labeling", and a
 * label that distinguished "bought" from "chosen by us" would be an admission
 * the reader does not need and the requirement does not ask for.
 *
 * **Every dimension is nullable and null means *any*.** A slot with all three
 * null pins its entity on every search of that type, which is the platform-wide
 * placement; setting `query` narrows it to one phrase, `categoryId` to one
 * category, `locationId` to one place. Specificity decides order — see
 * `rankFeaturedSlots`.
 */
export const SearchFeaturedSlotSchema = z
  .object({
    id: IdSchema,
    entityType: SearchEntityTypeSchema,
    entityId: IdSchema,
    /** Normalised with `normaliseSearchText` on write, so matching is exact. */
    query: z.string().nullable(),
    categoryId: IdSchema.nullable(),
    locationId: IdSchema.nullable(),
    /** Ties break on this; lower is higher on the page. */
    position: z.int().min(0),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    /** Why it was pinned. Required on write — an editorial decision with no reason is one nobody can review. */
    note: z.string(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
  })
  .strict();
export type SearchFeaturedSlot = z.infer<typeof SearchFeaturedSlotSchema>;

export const SearchFeaturedSlotWriteSchema = z
  .object({
    entityType: SearchEntityTypeSchema,
    entityId: IdSchema,
    query: z.string().trim().min(1).max(200).nullish(),
    categoryId: IdSchema.nullish(),
    locationId: IdSchema.nullish(),
    position: z.int().min(0).optional(),
    startsAt: IsoDateTimeSchema.nullish(),
    endsAt: IsoDateTimeSchema.nullish(),
    note: z.string().trim().min(1).max(500),
  })
  .strict()
  .refine((slot) => slot.startsAt == null || slot.endsAt == null || slot.startsAt < slot.endsAt, {
    message: 'A slot ends after it starts',
    path: ['endsAt'],
  });
export type SearchFeaturedSlotWrite = z.infer<typeof SearchFeaturedSlotWriteSchema>;

/** What a slot is matched against: the query as asked, and where it was asked. */
export interface FeaturedSlotContext {
  readonly entityType: SearchEntityType;
  readonly query?: string | undefined;
  /** Every category the search narrowed to, including none. */
  readonly categoryIds?: readonly string[] | undefined;
  /** The resolved location and its ancestors, so a city slot fires on a city search. */
  readonly locationIds?: readonly string[] | undefined;
  readonly at: Date;
}

/**
 * Does this slot apply?
 *
 * A null dimension matches anything; a set dimension must be matched exactly.
 * The asymmetry is deliberate and it is the difference between a slot that is
 * broad and one that is wrong: a slot pinned to `categoryId = coffee` must not
 * fire on a search with no category, because "everything near me" is not a
 * coffee search — it is a search a coffee shop would love to be pinned in, and
 * `SRCH-5` is about labelling paid placement honestly, not maximising it.
 *
 * The window is half-open (`startsAt <= at < endsAt`), the convention every
 * other dated JEIGER row uses, so a slot ending at midnight and one starting
 * there do not both fire for one instant.
 */
export function featuredSlotMatches(
  slot: SearchFeaturedSlot,
  context: FeaturedSlotContext,
): boolean {
  if (slot.entityType !== context.entityType) return false;

  const at = context.at.getTime();
  if (slot.startsAt !== null && new Date(slot.startsAt).getTime() > at) return false;
  if (slot.endsAt !== null && new Date(slot.endsAt).getTime() <= at) return false;

  if (slot.query !== null) {
    if (context.query === undefined) return false;
    if (normaliseSearchText(context.query) !== slot.query) return false;
  }
  if (slot.categoryId !== null && !(context.categoryIds ?? []).includes(slot.categoryId)) {
    return false;
  }
  if (slot.locationId !== null && !(context.locationIds ?? []).includes(slot.locationId)) {
    return false;
  }
  return true;
}

/** How many of the three dimensions a slot names. More is more specific. */
function slotSpecificity(slot: SearchFeaturedSlot): number {
  return (
    (slot.query === null ? 0 : 1) +
    (slot.categoryId === null ? 0 : 1) +
    (slot.locationId === null ? 0 : 1)
  );
}

/**
 * The matching slots, most specific first, then by `position`, then by id.
 *
 * Specificity beats position because the two are answers to different
 * questions: position orders slots that compete for the same search, while a
 * slot pinned to one phrase and a slot pinned to the whole platform are not
 * competing at all — the narrower one is the one the administrator wrote *for
 * this search*, and burying it under a platform-wide slot at position 0 would
 * make the narrow slot unbuyable.
 *
 * The final tie-break is the id, so the order is total and two runs of the same
 * query cannot disagree — which is what makes the cursor stable.
 */
export function rankFeaturedSlots(
  slots: readonly SearchFeaturedSlot[],
  context: FeaturedSlotContext,
): SearchFeaturedSlot[] {
  return slots
    .filter((slot) => featuredSlotMatches(slot, context))
    .toSorted((left, right) => {
      const bySpecificity = slotSpecificity(right) - slotSpecificity(left);
      if (bySpecificity !== 0) return bySpecificity;
      if (left.position !== right.position) return left.position - right.position;
      return left.id.localeCompare(right.id);
    });
}

/*
 * ---------------------------------------------------------------------------
 * Query analytics — feature map §5 ("Query analytics dashboard")
 * ---------------------------------------------------------------------------
 */

/** One day's counts for one normalised query. */
export const SearchQueryStatSchema = z
  .object({
    day: z.iso.date(),
    query: z.string(),
    entityType: SearchEntityTypeSchema.nullable(),
    searches: z.int().nonnegative(),
    /** Searches that returned nothing — the half of the dashboard worth acting on. */
    zeroResultSearches: z.int().nonnegative(),
  })
  .strict();
export type SearchQueryStat = z.infer<typeof SearchQueryStatSchema>;

export const SearchAnalyticsSummarySchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    totalSearches: z.int().nonnegative(),
    totalZeroResultSearches: z.int().nonnegative(),
    topQueries: z.array(SearchQueryStatSchema),
    topZeroResultQueries: z.array(SearchQueryStatSchema),
  })
  .strict();
export type SearchAnalyticsSummary = z.infer<typeof SearchAnalyticsSummarySchema>;
