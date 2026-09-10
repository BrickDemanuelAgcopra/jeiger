/* oxlint-disable no-await-in-loop -- the one loop that awaits builds documents
   one listing at a time. Every *query* it needs was already batched above it;
   what remains per listing is `HoursService.scheduleOf`, which reads the rows
   this module already has plus one location lookup, and fanning five hundred of
   those out would be the concurrency spike a batched read exists to avoid. */
/**
 * `business_index` — what a listing looks like to search (PDD §11, `BIZ-6`).
 *
 * The contributor pattern, exactly as `BusinessDataRightsContributor` and
 * `BusinessMediaOwnerContributor` do it: this module owns `businesses`, so this
 * module is what turns one into a document, and `modules/search` reads no table
 * of ours. It registers itself into `SearchDocumentRegistry` in its own
 * `onModuleInit`, so deleting this file also unregisters it.
 *
 * ## `load` returning `null` is how a listing leaves the index
 *
 * Only a `published` listing is a directory entry. A draft, a listing still in
 * the §8 submission queue, one suspended by Trust & Safety and one merged into
 * a duplicate all answer `null`, and the indexer deletes the document. That is
 * the same rule `BusinessService.getPublic` applies to a request, expressed
 * once more here because the index is a second surface with the same
 * obligation — a suspended business still answering searches would be an
 * enforcement action that did not take effect.
 *
 * ## Opening hours are expanded here, not evaluated
 *
 * `SRCH-3` wants "open now", and the index cannot evaluate a wall clock: every
 * listing has its own time zone. So the schedule is run through the hours
 * engine's `openingWindows` and stored as concrete UTC intervals over
 * `search.open_now_horizon_days`, where "open right now" becomes a `term` query
 * on an instant.
 *
 * The **closures are carried separately**, because `openingWindows` drops a
 * closed date entirely — a closure is the absence of an opening, not an opening
 * with a flag — and `BIZ-6` renders "Temporarily closed" and "Closed
 * permanently" as different badges. Without them the card could not tell the
 * two apart from an empty day.
 *
 * A listing whose time zone cannot be established gets **no windows at all**,
 * which reads as "hours unknown" on the card. Guessing UTC would report a
 * Sydney restaurant as closed to everybody, which is the failure
 * `HoursService` already refuses to make.
 *
 * ## Everything is read in batches
 *
 * A reindex loads five hundred listings at a time, so every read here is a
 * batch: one query for the rows and their pins, one for the categories, one for
 * the attribute answers, one for the taxonomy and one per distinct location for
 * the ancestor path. Per-listing reads would be four thousand round trips per
 * batch, which is the difference between a rebuild that takes minutes and one
 * that takes a day.
 */

import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  buildAttributeValues,
  EMPTY_AGGREGATE,
  openingWindows,
  type Category,
  type SearchAttributeValues,
  type VisibleAggregate,
} from '@jeiger/contracts';

import {
  REVIEW_AGGREGATE_LOOKUP,
  type ReviewAggregateLookup,
} from '../../content/reviews/review-aggregate.port.js';
import { SearchDocumentRegistry } from '../../search/index/document-source.registry.js';
import type {
  DateRangeValue,
  SearchDocument,
  SearchDocumentOrDeletion,
} from '../../search/index/search-document.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { AttributeService } from '../../taxonomy/attributes/attribute.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { BusinessBadgeService } from '../badges/business-badge.service.js';
import { BusinessStore } from '../business.store.js';
import type { BusinessRow } from '../entities/business.entity.js';
import { HoursService } from '../hours/hours.service.js';

/** Where a listing sits, resolved once per distinct location per batch. */
interface PlaceContext {
  readonly path: string[];
  readonly region: string | null;
  readonly city: string | null;
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** The one status a listing is a directory entry in. */
const INDEXED_STATUS = 'published';

@Injectable()
export class BusinessSearchContributor implements OnModuleInit {
  constructor(
    private readonly registry: SearchDocumentRegistry,
    private readonly store: BusinessStore,
    private readonly hours: HoursService,
    private readonly badges: BusinessBadgeService,
    private readonly categories: CategoryService,
    private readonly attributes: AttributeService,
    private readonly locations: LocationService,
    private readonly config: ConfigStore,
    @Inject(REVIEW_AGGREGATE_LOOKUP) private readonly reviews: ReviewAggregateLookup,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      index: 'business',
      load: async (ids) => this.load(ids),
      scan: async (cursor, size) => {
        const ids = await this.store.scanIds(cursor, size);
        // The cursor is the last id of the page; `null` when the page came back
        // short, which is the only reliable end-of-walk signal for a keyset.
        return { ids, cursor: ids.length < size ? null : (ids.at(-1) ?? null) };
      },
    });
  }

  /** Documents for these ids, in the same order, `null` where one should not be indexed. */
  async load(ids: readonly string[]): Promise<SearchDocumentOrDeletion[]> {
    if (ids.length === 0) return [];

    const found = await this.store.findManyWithPins(ids);
    const live = [...found.values()].filter(({ row }) => row.status === INDEXED_STATUS);
    if (live.length === 0) return ids.map(() => null);

    const liveIds = live.map(({ row }) => row.id);
    const [categoryLinks, attributeAnswers, tree, horizonDays] = await Promise.all([
      this.store.categoriesForMany(liveIds),
      this.store.attributesForMany(liveIds),
      this.attributes.tree({ status: 'active' }),
      this.config.get('search.open_now_horizon_days'),
    ]);

    const flatAttributes = tree.flatMap((group) => group.attributes);
    const categoryById = await this.categoryLookup(categoryLinks.map((link) => link.categoryId));
    const places = await this.placeLookup(live.map(({ row }) => row.locationId));
    const badgesFor = await this.badges.badgesForMany(live.map(({ row }) => row));
    // P22 filled the two fields P21 shipped empty. One batched read per page,
    // with `review.min_reviews_for_display` already applied by the port — the
    // threshold is `REV-1`'s rule and lives with the reviews, so `minRating`
    // and the rating sort cannot accidentally rank by an average the card is
    // withholding.
    const ratings = await this.reviews.aggregatesFor('business', liveIds);

    const documents = new Map<string, SearchDocument>();
    for (const [position, entry] of live.entries()) {
      const links = categoryLinks.filter((link) => link.businessId === entry.row.id);
      const answers = attributeAnswers.filter((answer) => answer.businessId === entry.row.id);

      documents.set(
        entry.row.id,
        await this.toDocument({
          row: entry.row,
          coordinates: entry.coordinates,
          categories: links
            .map((link) => categoryById.get(link.categoryId))
            .filter((category): category is Category => category !== undefined),
          attributes: buildAttributeValues(
            answers.map((answer) => ({ attributeId: answer.attributeId, value: answer.value })),
            flatAttributes,
          ),
          place: places.get(entry.row.locationId ?? '') ?? { path: [], region: null, city: null },
          badges: badgesFor[position] ?? [],
          rating: ratings.get(entry.row.id) ?? EMPTY_AGGREGATE,
          horizonDays,
        }),
      );
    }

    return ids.map((id) => documents.get(id) ?? null);
  }

  /* ---------------------------------------------------------------- private */

  private async toDocument(input: {
    row: BusinessRow;
    coordinates: { latitude: number; longitude: number } | null;
    categories: Category[];
    attributes: SearchAttributeValues;
    place: PlaceContext;
    badges: string[];
    rating: VisibleAggregate;
    horizonDays: number;
  }): Promise<SearchDocument> {
    const { row } = input;
    const hours = await this.openingHours(row, input.horizonDays);

    return {
      id: row.id,
      entityType: 'business',
      // A published listing is searchable. `BIZ-*` gives a business no
      // "hide me from search" switch — that is `GRP-2`'s and `EVT-*`'s — so the
      // field is constant here rather than absent, because every query filters
      // on it.
      searchable: true,

      slug: row.slug,
      name: row.name,
      description: row.description,
      // Specialties and highlights are findable text that is not the name and
      // not the body: "we do gluten-free" should match, and a caller never sees
      // which field it matched in.
      keywords: [...row.specialties, ...row.highlights],
      tags: [],

      categoryIds: input.categories.map((category) => category.id),
      categorySlugs: input.categories.map((category) => category.slug),
      categoryLabels: input.categories.map((category) => category.name),
      topicIds: [],

      location:
        input.coordinates === null
          ? null
          : { lat: input.coordinates.latitude, lon: input.coordinates.longitude },
      locationId: row.locationId,
      locationPath: input.place.path,
      region: input.place.region,
      city: input.place.city,

      // `products.images` is the product's own gallery; a listing's photos are
      // the media rows that name it as owner, which P17 owns. Left empty until
      // the listing gallery has a reader — a card renders without a photo, and
      // an empty array is honest where a wrong id would not be.
      imageIds: [],
      badges: input.badges,
      highlights: row.highlights,

      // `REV-1`'s aggregate, with the display threshold already applied:
      // `rating` is null on a listing with too few reviews to average, and
      // `reviewCount` is the honest number either way. Filtering and sorting on
      // a number the card is withholding would rank by something nobody can see.
      rating: input.rating.rating,
      reviewCount: input.rating.reviewCount,

      attributes: input.attributes,

      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),

      priceLevel: row.priceLevel,
      ...hours,
      venueCapable: row.venueCapable,
      venueCapacity: row.venueCapacity,
      claimed: row.claimedAt !== null,
      verified: row.verifiedAt !== null,
    };
  }

  /**
   * The schedule, expanded into instants.
   *
   * The horizon starts a day early, because `openingWindows` returns the
   * openings that *start* on each date and an overnight shift belongs to the
   * evening it opened — so a window covering 2 a.m. today began yesterday.
   */
  private async openingHours(
    row: BusinessRow,
    horizonDays: number,
  ): Promise<
    Pick<
      SearchDocument,
      'openWindows' | 'openWindowsUntil' | 'temporaryClosures' | 'permanentlyClosedFrom'
    >
  > {
    const { schedule, timezone } = await this.hours.scheduleOf(row);

    const closures = schedule.closures.filter((closure) => closure.kind === 'temporary');
    const permanent = schedule.closures.find((closure) => closure.kind === 'permanent');

    const shared = {
      temporaryClosures: closures.map((closure) => toDateRange(closure.startsOn, closure.endsOn)),
      permanentlyClosedFrom: permanent?.startsOn ?? null,
    };

    if (timezone === null) {
      // "We do not know when this place is open" — which the card renders as an
      // absent open state, not as "closed". Guessing UTC would report a Sydney
      // restaurant shut to everybody.
      return { openWindows: [], openWindowsUntil: null, ...shared };
    }

    const from = new Date(Date.now() - MS_PER_DAY).toISOString().slice(0, 10);
    const windows = openingWindows(schedule, timezone, from, horizonDays + 1);

    return {
      openWindows: windows.map((window) => ({
        gte: window.opensAt.toISOString(),
        lt: window.closesAt.toISOString(),
      })),
      // The end of what was expanded, which is what the daily refresh job
      // selects on. Null when nothing was expanded, so a listing with no hours
      // is not re-read every night for a schedule it does not have.
      openWindowsUntil:
        windows.length === 0 ? null : new Date(Date.now() + horizonDays * MS_PER_DAY).toISOString(),
      ...shared,
    };
  }

  /** The categories named by a batch's links, read once each. */
  private async categoryLookup(ids: readonly string[]): Promise<Map<string, Category>> {
    const unique = [...new Set(ids)];
    const found = await Promise.all(
      unique.map(async (id) => {
        try {
          return await this.categories.get(id);
        } catch {
          // A category merged away between the link being written and this
          // read. The listing is still indexable; it simply has one fewer
          // category until `taxonomy.updated` triggers a reindex.
          return undefined;
        }
      }),
    );

    return new Map(
      found
        .filter((category): category is Category => category !== undefined)
        .map((category) => [category.id, category]),
    );
  }

  /** The ancestor path, country and city for each distinct location in a batch. */
  private async placeLookup(
    locationIds: readonly (string | null)[],
  ): Promise<Map<string, PlaceContext>> {
    const unique = [...new Set(locationIds.filter((id): id is string => id !== null))];
    const entries = await Promise.all(
      unique.map(async (id): Promise<[string, PlaceContext]> => {
        try {
          const path = await this.locations.ancestors(id);
          return [
            id,
            {
              path: path.map((node) => node.id),
              // `code` on a country node is the alpha-2 every other JEIGER
              // surface groups by.
              region: path.find((node) => node.kind === 'country')?.code ?? null,
              city: path.find((node) => node.kind === 'city')?.name ?? null,
            },
          ];
        } catch {
          // A listing pinned to a location that has since been deleted. It
          // stays searchable by name; only the place filters lose it.
          return [id, { path: [id], region: null, city: null }];
        }
      }),
    );

    return new Map(entries);
  }
}

/**
 * A closure's dates as a half-open instant range.
 *
 * `endsOn` is the last closed **day**, so the exclusive bound is the following
 * midnight — a closure ending on the 9th covers all of the 9th. An open-ended
 * temporary closure is given a far bound rather than none, because a
 * `date_range` with no upper bound and one with an upper bound of "forever" are
 * the same thing to a `term` query and only one of them is expressible.
 */
function toDateRange(startsOn: string, endsOn: string | null): DateRangeValue {
  const start = `${startsOn}T00:00:00.000Z`;
  if (endsOn === null) return { gte: start, lt: '9999-12-31T00:00:00.000Z' };

  const end = new Date(`${endsOn}T00:00:00.000Z`);
  end.setUTCDate(end.getUTCDate() + 1);
  return { gte: start, lt: end.toISOString() };
}
