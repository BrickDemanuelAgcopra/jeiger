/**
 * `event_index` — what an event looks like to search (PDD §11, `EVT-1`,
 * `SRCH-1`).
 *
 * `SearchDocumentRegistry` has held an unclaimed `event` index since P21, and
 * `SearchCdcConsumer` has subscribed to `event.published` with nothing
 * publishing. P43 claims both. This module owns `events`, so this module turns
 * one into a document; `modules/search` reads no table of ours.
 *
 * ## `load` answers `null` for everything that is not a directory entry
 *
 * An event is in the index only while **all four** hold:
 *
 * 1. it is **published** — a draft is unfinished, a cancelled or archived event
 *    is not somewhere anybody can go;
 * 2. it has **not ended** — a search for things to do is a search for things
 *    still to come, and the daily reindex sweeps the ones that passed;
 * 3. its kind is not in **`UNINDEXED_EVENT_TYPES`** — a Date Event is two people
 *    at a table, and an Elite-only event has a closed audience (PRD §12 q225);
 * 4. it is **standalone, or its group is approved and public** — asked through
 *    `GROUP_EVENTS`, so an event in a private group is exactly as unfindable as
 *    the group itself, and a suspended group's events leave with it.
 *
 * `null` deletes the document, for the reason `GroupSearchContributor` gives:
 * `searchable: false` is for a source with a privileged reader, and none of
 * these has one.
 *
 * ## `startsAtLocalMinutes` is computed in the event's own zone
 *
 * The time-of-day filter asks "an evening event", which means evening where the
 * event is. `SearchDocument` has carried the field since P21 for exactly that;
 * it is minutes from local midnight in `timezone`, via `Intl`.
 *
 * ## Everything is read in batches
 *
 * Rows, themes, topics, group contexts, places and categories: one call per
 * page each, never one per event.
 *
 * ## `featured` is P87a's boost, asked of the module that sells it
 *
 * `SRCH-4`'s `sponsorship` weight reads one field, `featured`, and P79 fed it
 * from `masonry.featured.buy` alone. `EVT-10`'s Event Boost is the second thing
 * that means it — feature map §11's Super Admin column has called it the
 * "featured override" from the beginning — so the document asks
 * `SPONSORED_SUBJECTS` whether a boost is running.
 *
 * Injected **`@Optional()`**, like `SPONSORED_UNITS`: `api-indexer` may be a
 * composition root without the ads module, and an event with no advertising is
 * simply not featured. The port never throws for the same reason. And the lift
 * is zero until an administrator sets `ranking.weights.sponsorship`, which has
 * no default — the shipped ordering is the one this repository already had.
 */

import { Inject, Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { UNINDEXED_EVENT_TYPES, type Category, type Topic } from '@jeiger/contracts';

import { LocationService } from '../../geo/locations/location.service.js';
import {
  GROUP_EVENTS,
  type GroupEventContext,
  type GroupEventsPort,
} from '../../group/group-events.port.js';
import {
  SPONSORED_SUBJECTS,
  type SponsoredSubjectsPort,
} from '../../ads/serving/sponsored-subjects.port.js';
import { SearchDocumentRegistry } from '../../search/index/document-source.registry.js';
import type {
  SearchDocument,
  SearchDocumentOrDeletion,
} from '../../search/index/search-document.types.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { TopicService } from '../../taxonomy/topics/topic.service.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventStore } from '../event.store.js';
import { isNetworkEvent, NetworkEventRules } from '../network/network-event-rules.js';
import { EventVisibilityStore } from '../visibility/event-visibility.store.js';

interface PlaceContext {
  readonly path: string[];
  readonly region: string | null;
  readonly city: string | null;
}

const NO_PLACE: PlaceContext = { path: [], region: null, city: null };
const NO_BOOSTS: ReadonlySet<string> = new Set<string>();
const MS_PER_MINUTE = 60_000;

@Injectable()
export class EventSearchContributor implements OnModuleInit {
  constructor(
    private readonly registry: SearchDocumentRegistry,
    private readonly store: EventStore,
    private readonly topics: TopicService,
    private readonly categories: CategoryService,
    private readonly locations: LocationService,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
    private readonly networks: NetworkEventRules,
    @Optional()
    @Inject(SPONSORED_SUBJECTS)
    private readonly promotions?: SponsoredSubjectsPort,
    // TASK-258b: an unlisted or private event is never indexed.
    @Optional() private readonly visibility?: EventVisibilityStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      index: 'event',
      load: async (ids) => this.load(ids),
      scan: async (cursor, size) => {
        const ids = await this.store.scanIds(cursor, size);
        return { ids, cursor: ids.length < size ? null : (ids.at(-1) ?? null) };
      },
    });
  }

  /** Documents for these ids, in the same order, `null` where one should not be indexed. */
  async load(ids: readonly string[], now: Date = new Date()): Promise<SearchDocumentOrDeletion[]> {
    if (ids.length === 0) return [];

    const found = await this.store.findMany(ids);
    const candidates = [...found.values()].filter((row) => isCandidate(row, now));
    if (candidates.length === 0) return ids.map(() => null);

    const groupIds = candidates.flatMap((row) => (row.groupId === null ? [] : [row.groupId]));
    const [groups, networkAudiences] = await Promise.all([
      this.groups.contextsFor(groupIds),
      this.networks.audiencesOf(candidates),
    ]);
    // P100b: a network event is indexed exactly when anybody may see it (ADR-136).
    const unlisted =
      (await this.visibility?.unlistedAmong(candidates.map((row) => row.id))) ?? new Set();
    const live = candidates.filter(
      (row) =>
        !unlisted.has(row.id) &&
        (isNetworkEvent(row)
          ? networkAudiences.get(row.id) === 'everyone'
          : groupAllows(row, groups)),
    );
    if (live.length === 0) return ids.map(() => null);

    const liveIds = live.map((row) => row.id);
    const [topics, places, categories, boosted] = await Promise.all([
      this.topics.assignedToMany('event', liveIds),
      this.placeLookup(live.map((row) => row.locationId)),
      this.categoryLookup(live.map((row) => row.categoryId)),
      this.promotions?.promotedIds('event', liveIds, now) ?? Promise.resolve(NO_BOOSTS),
    ]);

    const documents = new Map<string, SearchDocument>(
      live.map((row) => [
        row.id,
        toDocument(
          row,
          topics.get(row.id) ?? [],
          places.get(row.locationId ?? '') ?? NO_PLACE,
          row.categoryId === null ? undefined : categories.get(row.categoryId),
          boosted.has(row.id),
        ),
      ]),
    );
    return ids.map((id) => documents.get(id) ?? null);
  }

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
          return [id, { path: [id], region: null, city: null }];
        }
      }),
    );
    return new Map(entries);
  }

  private async categoryLookup(
    categoryIds: readonly (string | null)[],
  ): Promise<Map<string, Category>> {
    const unique = [...new Set(categoryIds.filter((id): id is string => id !== null))];
    const found = await Promise.all(
      unique.map(async (id) => {
        try {
          return await this.categories.get(id);
        } catch {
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

/** Rules 1–3: status, time and kind, decidable from the row alone. */
function isCandidate(row: EventRow, now: Date): boolean {
  if (row.status !== 'published') return false;
  if (UNINDEXED_EVENT_TYPES.includes(row.type)) return false;
  if (row.startsAt === null || row.durationMin === null) return false;
  return row.startsAt.getTime() + row.durationMin * MS_PER_MINUTE >= now.getTime();
}

/** Rule 4: a group event is indexed only while its group is approved and public. */
function groupAllows(row: EventRow, groups: ReadonlyMap<string, GroupEventContext>): boolean {
  if (row.groupId === null) return true;
  const group = groups.get(row.groupId);
  return group !== undefined && group.status === 'approved' && group.visibility === 'public';
}

/** Minutes from local midnight at the event, in its own zone. Null if the zone is unknown. */
export function localMinutes(instant: Date, timezone: string | null): number | null {
  if (timezone === null) return null;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(instant);
    const hour = Number(parts.find((part) => part.type === 'hour')?.value);
    const minute = Number(parts.find((part) => part.type === 'minute')?.value);
    return Number.isFinite(hour) && Number.isFinite(minute) ? hour * 60 + minute : null;
  } catch {
    return null;
  }
}

function toDocument(
  row: EventRow,
  topics: readonly Topic[],
  place: PlaceContext,
  category: Category | undefined,
  featured: boolean,
): SearchDocument {
  // `isCandidate` has already required both.
  const startsAt = row.startsAt as Date;
  const endsAt = new Date(startsAt.getTime() + (row.durationMin ?? 0) * MS_PER_MINUTE);

  return {
    id: row.id,
    entityType: 'event',
    searchable: true,

    // An event has no custom URL; its id is its address.
    slug: row.id,
    name: row.title ?? '',
    description: row.description,
    keywords: topics.map((topic) => topic.name),
    tags: [],

    categoryIds: category === undefined ? [] : [category.id],
    categorySlugs: category === undefined ? [] : [category.slug],
    categoryLabels: category === undefined ? [] : [category.name],
    topicIds: topics.map((topic) => topic.id),

    location: null,
    locationId: row.locationId,
    locationPath: place.path,
    region: place.region,
    city: place.city,

    imageIds: [],
    badges: [],
    highlights: [],

    // P87a: a running Event Boost, which `ranking.weights.sponsorship` lifts.
    // A ranking signal, not a label — a boosted event in organic results is not
    // an advertisement and is not marked as one.
    featured,

    // Event reviews are P50's.
    rating: null,
    reviewCount: 0,
    attributes: { bool: {}, terms: {}, number: {} },

    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),

    // The event half of the shape, reserved for P43 since P21.
    startsAt: startsAt.toISOString(),
    endsAt: endsAt.toISOString(),
    startsAtLocalMinutes: localMinutes(startsAt, row.timezone),
    format: row.format,
    groupId: row.groupId,
  };
}
