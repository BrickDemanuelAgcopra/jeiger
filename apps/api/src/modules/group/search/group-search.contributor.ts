/**
 * `group_index` — what a group looks like to search (PDD §11, `GRP-2`,
 * `SRCH-1`).
 *
 * `SearchDocumentRegistry` has carried an unclaimed `group` entry since P21,
 * which it answers by logging "No document source for group" once and
 * maintaining nothing. P42 claims it, the same way
 * `BusinessSearchContributor` claims `business`: this module owns `groups`, so
 * this module is what turns one into a document, and `modules/search` reads no
 * table of ours.
 *
 * ## `load` returning `null` is how a group leaves the index, and privacy is
 * the interesting case
 *
 * Only an **approved, public** group is a directory entry. A pending, rejected,
 * closed, suspended or deleted one answers `null` and the indexer deletes — the
 * same rule the detail route applies, expressed once more here because the
 * index is a second surface with the same obligation.
 *
 * A **private** group answers `null` too, and that is P42's acceptance
 * criterion stated at its source. `SearchDocument.searchable` exists for a
 * source that wants to keep a document available to a *privileged reader* —
 * P65's `people_index` is the case it was written for — and a private group has
 * no such reader: nothing in §10 offers members a search that outsiders do not
 * get. A `searchable: false` document would therefore be a copy of the group's
 * name, description and member count sitting in a store that has no use for it,
 * and one query built without the filter away from being public.
 *
 * The decision itself is `groupVisibilityFor(...).indexable` in
 * `@jeiger/contracts` — the same function the detail route asks — so the index
 * and the page cannot come to different conclusions about what private means.
 *
 * ## Everything is read in batches
 *
 * A reindex loads `GROUP_INDEX_BATCH_SIZE` groups at a time, so every read here
 * is one query for the page: the rows, the topics
 * (`TopicService.assignedToMany`, added for this), the categories, and one
 * ancestor lookup per *distinct* location. Per-group reads would be two
 * thousand round trips per batch.
 *
 * ## What the document does not carry
 *
 * **No member list, ever** — not ids, not names, not a count of pending
 * requests. §10's first hide option is the member list, and a document that
 * carried it would put the one thing a private group hides into the store with
 * the loosest access control in the platform. `memberCount` is a number and is
 * carried, because `SRCH-1` sorts on it and a size is not a roster.
 *
 * **No rating.** `REV-1` aggregates are `modules/content`'s and no document
 * says a group is a reviewable entity; §40's admin nav lists "Group Reviews",
 * which is P50's. The fields ship as `null`/`0` rather than absent because a
 * mixed-type sort needs them to exist.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { groupVisibilityFor, type Category, type Topic } from '@jeiger/contracts';

import { SearchDocumentRegistry } from '../../search/index/document-source.registry.js';
import type {
  SearchDocument,
  SearchDocumentOrDeletion,
} from '../../search/index/search-document.types.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import { GroupStore } from '../group.store.js';
import type { GroupRow } from '../entities/group.entity.js';

/** Where a group sits, resolved once per distinct location per batch. */
interface PlaceContext {
  readonly path: string[];
  readonly region: string | null;
  readonly city: string | null;
}

const NO_PLACE: PlaceContext = { path: [], region: null, city: null };

@Injectable()
export class GroupSearchContributor implements OnModuleInit {
  constructor(
    private readonly registry: SearchDocumentRegistry,
    private readonly store: GroupStore,
    private readonly topics: TopicService,
    private readonly categories: CategoryService,
    private readonly locations: LocationService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      index: 'group',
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

    const found = await this.store.findMany(ids);
    const live = [...found.values()].filter((row) => this.isIndexable(row));
    if (live.length === 0) return ids.map(() => null);

    const liveIds = live.map((row) => row.id);
    const [topics, places, categories] = await Promise.all([
      this.topics.assignedToMany('group', liveIds),
      this.placeLookup(live.map((row) => row.locationId)),
      this.categoryLookup(live.map((row) => row.categoryId)),
    ]);

    const documents = new Map<string, SearchDocument>(
      live.map((row) => [
        row.id,
        this.toDocument(
          row,
          topics.get(row.id) ?? [],
          places.get(row.locationId ?? '') ?? NO_PLACE,
          row.categoryId === null ? undefined : categories.get(row.categoryId),
        ),
      ]),
    );

    return ids.map((id) => documents.get(id) ?? null);
  }

  /**
   * Approved and public, decided by the same function the detail route uses.
   *
   * `'outsider'` because an index has no viewer — `indexable` does not depend on
   * the relation, and passing the loosest one makes that impossible to misread.
   */
  private isIndexable(row: GroupRow): boolean {
    return groupVisibilityFor(
      { status: row.status, visibility: row.visibility, hidden: row.hiddenSections },
      'outsider',
    ).indexable;
  }

  private toDocument(
    row: GroupRow,
    topics: readonly Topic[],
    place: PlaceContext,
    category: Category | undefined,
  ): SearchDocument {
    return {
      id: row.id,
      entityType: 'group',
      // Constant `true`, because a group that is not searchable is not in the
      // index at all — see the header. Present rather than absent because every
      // query filters on it.
      searchable: true,

      slug: row.slug,
      name: row.name,
      description: row.description,
      // Findable text that is neither the name nor the body. A group's topics
      // are its keywords in the way a business's specialties are: somebody
      // searching "bouldering" should find the group tagged with it.
      keywords: topics.map((topic) => topic.name),
      tags: [],

      categoryIds: category === undefined ? [] : [category.id],
      categorySlugs: category === undefined ? [] : [category.slug],
      categoryLabels: category === undefined ? [] : [category.name],
      topicIds: topics.map((topic) => topic.id),

      // A group's place is its `location_id`, so the point is the location's
      // centroid rather than a pin of its own — a group meets in a city, not at
      // an address.
      location: null,
      locationId: row.locationId,
      locationPath: place.path,
      region: place.region,
      city: place.city,

      // The cover is a `media` row this module does not read; the gallery has no
      // reader here for the same reason `BusinessSearchContributor` leaves it
      // empty. An empty array is honest where a wrong id would not be.
      imageIds: [],
      badges: [],
      highlights: [],

      // P50 (`GRP-4`) is where group reviews arrive. Present and empty so the
      // mixed-type sort has a field to sort on.
      rating: null,
      reviewCount: 0,

      // No taxonomy attributes on a group: `TAX-3`'s families hang off a
      // business category, and §10 gives a group a category and topics and no
      // attribute answers. Present and empty because the mapping has the paths.
      attributes: { bool: {}, terms: {}, number: {} },

      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),

      // The two group-specific fields the document shape has reserved for P42
      // since P21. `memberCount` is a size, not a roster — see the header.
      memberCount: row.memberCount,
      privacy: row.visibility,
    };
  }

  /** One lookup per distinct location in the batch. */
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
              region: path.find((node) => node.kind === 'country')?.code ?? null,
              city: path.find((node) => node.kind === 'city')?.name ?? null,
            },
          ];
        } catch {
          // A group pinned to a location that has since been removed. It stays
          // searchable by name; only the place filters lose it.
          return [id, { path: [id], region: null, city: null }];
        }
      }),
    );
    return new Map(entries);
  }

  /** One lookup per distinct category in the batch. */
  private async categoryLookup(
    categoryIds: readonly (string | null)[],
  ): Promise<Map<string, Category>> {
    const unique = [...new Set(categoryIds.filter((id): id is string => id !== null))];
    const found = await Promise.all(
      unique.map(async (id) => {
        try {
          return await this.categories.get(id);
        } catch {
          // A category merged or removed since the group chose it. The group
          // stays indexed without one rather than dropping out of search.
          return undefined;
        }
      }),
    );

    return new Map(
      found.flatMap((category) =>
        category === undefined ? [] : [[category.id, category] as const],
      ),
    );
  }
}
