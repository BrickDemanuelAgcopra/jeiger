/**
 * The shape of a document in every JEIGER search index (PDD §11).
 *
 * Deliberately **one shape for all five indexes**, not five. The indexes are
 * separate — so a reindex, a mapping change, a shard count and a
 * `search.index_rules` toggle are all per type — but their *fields* are mostly
 * the same question asked of different rows: a business, a product, a group and
 * an event each have a name, categories, media, a rating, a place and a set of
 * taxonomy attributes. Five mappings would be four copies of that agreement,
 * kept in step by hand.
 *
 * The type-specific fields are present in the mapping of every index and absent
 * from documents that have no answer for them. That costs nothing — OpenSearch
 * stores no field it is not given — and it is what lets `SRCH-1`'s global
 * search sort a mixed result set on one field.
 *
 * ## `searchable` is the whole of "search visibility"
 *
 * Feature map §5 gives the business "search visibility toggles (group/event/
 * private)" and the Super Admin "index rules". This module implements the
 * second (`search.index_rules`) and knows nothing about the first: a document
 * source hands over `searchable: false`, or hands over nothing at all, and the
 * indexer deletes. `modules/search` must not learn what "private group" means,
 * because that is the group module's rule and it will change.
 *
 * Every query filters on `searchable: true`. The field exists rather than the
 * document simply being deleted so that a source *can* keep a document
 * available to a privileged reader later — P65's `people_index` is that case.
 *
 * ## Opening hours are ranges, not a boolean
 *
 * `openWindows` is the one design decision in this file worth reading twice.
 * `SRCH-3` wants "open now", and a stored boolean cannot answer it: it is stale
 * the moment it is written, and refreshing it per minute per document is not a
 * thing anybody does. Nor can the query evaluate a wall clock, because each
 * document has its own time zone.
 *
 * So the schedule is *expanded* into concrete UTC intervals by the hours engine
 * (`openingWindows` in `@jeiger/contracts`) and stored as a multi-valued
 * `date_range`. "Open right now" is then a `term` query on the instant, which
 * is exact rather than approximate, and the same ranges give the card its
 * `closesAt`/`opensAt` with no second read. A daily job re-expands a document
 * before `openWindowsUntil` runs out.
 *
 * The two closure states are carried beside the windows rather than inside
 * them, because a closure is the *absence* of an opening — `openingWindows`
 * drops a closed date entirely — and `BIZ-6` renders "Temporarily closed" and
 * "Closed" as different badges.
 *
 * ## `indexRun` is how a reindex removes what is no longer there
 *
 * A full reindex stamps every document it writes with its run id and then
 * deletes everything in the index that is not stamped with it. That is what
 * makes the operation *idempotent* — running it twice leaves the identical set
 * — and it is why the field is on the document rather than in a side table.
 */

import type { SearchAttributeValues, SearchEntityType } from '@jeiger/contracts';

/** A half-open interval, in the shape OpenSearch's `date_range` takes. */
export interface DateRangeValue {
  /** Inclusive lower bound, ISO-8601. */
  readonly gte: string;
  /** Exclusive upper bound, ISO-8601. */
  readonly lt: string;
}

/**
 * The three buckets a taxonomy attribute is indexed under.
 *
 * The contracts type rather than a copy, because `buildAttributeValues`
 * produces it and `attributeFieldPath` names the paths inside it — a second
 * declaration here would be the same agreement written twice, in the one place
 * where the indexer and the query builder must not drift.
 */
export type DocumentAttributes = SearchAttributeValues;

export interface SearchDocument {
  readonly id: string;
  readonly entityType: SearchEntityType;
  /** Every query filters on this. False is indexed-but-hidden; absent is deleted. */
  readonly searchable: boolean;

  readonly slug: string;
  readonly name: string;
  readonly description: string | null;
  /**
   * Text that should match but is not the name or the body: a business's
   * specialties and highlights, a product's business name, a group's rules.
   * One field rather than five, because they are all "other words this row is
   * findable by" and a caller never sees which one matched.
   */
  readonly keywords: string[];
  readonly tags: string[];

  readonly categoryIds: string[];
  readonly categorySlugs: string[];
  readonly categoryLabels: string[];
  readonly topicIds: string[];

  /** `{ lat, lon }` — OpenSearch's `geo_point`. Null for a row with no place. */
  readonly location: { readonly lat: number; readonly lon: number } | null;
  readonly locationId: string | null;
  /**
   * The location and its ancestors, so a search narrowed to a country matches a
   * document pinned to a city inside it — and so a featured slot scoped to a
   * region fires on a city search.
   */
  readonly locationPath: string[];
  /** Alpha-2 country. Denormalised because `HOME-6` and `ANA-1` both group by it. */
  readonly region: string | null;
  readonly city: string | null;

  readonly imageIds: string[];
  readonly badges: string[];
  readonly highlights: string[];

  /**
   * `REV-1` aggregates, `null`/`0` until P22 computes them.
   *
   * Present now because the field has to exist before the `minRating` filter
   * and the `rating` sort can be written at all, and because adding a field to
   * a live index means a reindex.
   */
  readonly rating: number | null;
  readonly reviewCount: number;

  readonly attributes: DocumentAttributes;

  readonly createdAt: string;
  readonly updatedAt: string;
  /** When this document was last written. Set by the indexer, not by the source. */
  readonly indexedAt?: string;
  /** The reindex run that wrote it, for the stale sweep. Absent for a CDC write. */
  readonly indexRun?: string | null;

  /* ------------------------------------------------------------ business */

  readonly priceLevel?: number | null;
  readonly openWindows?: DateRangeValue[];
  /** The end of the expanded horizon. The refresh job selects on it. */
  readonly openWindowsUntil?: string | null;
  readonly temporaryClosures?: DateRangeValue[];
  readonly permanentlyClosedFrom?: string | null;
  readonly venueCapable?: boolean;
  readonly venueCapacity?: number | null;
  readonly claimed?: boolean;
  readonly verified?: boolean;

  /* ------------------------------------------------------------- product */

  readonly businessId?: string | null;
  readonly businessName?: string | null;
  readonly priceMinor?: number | null;
  readonly currency?: string | null;
  readonly stockStatus?: string | null;
  /**
   * "Somebody paid for this to rank higher" — what `ranking.weights.sponsorship`
   * weighs. A ranking signal, never a sponsored label: a unit served into a
   * slot is labelled `sponsored: true` by the surface that drew it, and a
   * document carrying this is an ordinary organic result.
   *
   * Two things mean it, and they are not the same purchase: a business's
   * `masonry.featured.buy` on a product (P79), and a running Event Boost on an
   * event (P87a, asked through `SPONSORED_SUBJECTS`). Both are zero-weight
   * until an administrator sets `ranking.weights`, which has no default.
   */
  readonly featured?: boolean;

  /* --------------------------------------------------- event (P43 fills) */

  readonly startsAt?: string | null;
  readonly endsAt?: string | null;
  /**
   * Minutes from local midnight at the venue.
   *
   * The time-of-day filter is a range query on this rather than on `startsAt`,
   * for the reason `openWindows` exists: "an evening event" means evening where
   * the event is, and a UTC instant cannot be compared against a wall-clock
   * band without the document's own zone.
   */
  readonly startsAtLocalMinutes?: number | null;
  readonly format?: string | null;
  readonly groupId?: string | null;

  /* --------------------------------------------------- group (P42 fills) */

  readonly memberCount?: number | null;
  readonly privacy?: string | null;

  /* ------------------------------------------- semantic search (P83b) */

  /**
   * `SRCH-2`'s vector, and the two fields a source never writes.
   *
   * They are attached by `DocumentEmbedder` after the source has built the
   * document, on the way into the index, and that placement is the point:
   * embedding is `modules/search`'s concern, so a module that owns indexable
   * rows must not learn that a model exists, which vendor answers, or how wide
   * a vector is. It writes the words; this module decides what to do with them.
   *
   * Both are absent unless `search.vector` is on **and** the running index's
   * mapping actually carries the field. A `dynamic: 'strict'` mapping rejects
   * the whole document otherwise, which is why turning the setting on is a
   * rebuild rather than a toggle.
   */
  readonly embedding?: readonly number[];
  /**
   * `embeddingFingerprintOf(text, model, dimension)` for the vector beside it.
   *
   * On the document rather than in a side table, for the reason `indexRun` is:
   * a reindex reads it back to decide which documents still need embedding, and
   * a second store to keep in step would be a second thing to go wrong. It
   * covers the model and the dimension as well as the text, so switching models
   * re-embeds everything rather than leaving half an index in one vector space.
   */
  readonly embeddingHash?: string;
}

/**
 * What a module hands the indexer for one entity.
 *
 * `null` means **delete the document**: an unpublished listing, an archived
 * product, a group that turned search visibility off, a row that no longer
 * exists. One return value for all four, because from the indexer's side they
 * are one instruction, and telling them apart would mean `modules/search`
 * knowing what each module's states mean.
 */
export type SearchDocumentOrDeletion = SearchDocument | null;
