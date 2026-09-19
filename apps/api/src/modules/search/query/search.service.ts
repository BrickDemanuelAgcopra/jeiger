/* oxlint-disable no-await-in-loop -- the one loop that awaits reads a handful of
   editorial slots per entity type, and a search names one or two types. Fanning
   them out would be five concurrent connections for rows behind a covering
   index, on the hottest read path in the system. */
/**
 * `SRCH-1`, `SRCH-3` and `SRCH-5` — one search, end to end.
 *
 * The orchestration around `query-builder.ts`: resolve everything the builder
 * needs that requires I/O, run the query, pin the editorial slots, present the
 * cards, and count what happened. The builder itself stays pure so the meaning
 * of a filter combination is testable without any of this.
 *
 * ## Sponsored slots are a *second* query, and are prepended
 *
 * `SRCH-5` requires labelled sponsored results. They are resolved by matching
 * rule (`rankFeaturedSlots`) and then fetched **by id through the same index**,
 * with the same `searchable: true` filter — which is what makes a slot naming a
 * suspended business, an archived product or a deleted row simply not appear,
 * rather than render a card with nothing behind it.
 *
 * They are prepended to the **first page only**. A pinned result repeated at
 * every scroll step would be an advertisement shown ten times for one
 * placement, and the cursor would have to carry which ones had already been
 * shown. Organic hits that duplicate a pinned one are dropped from the page, so
 * a business is never on screen twice.
 *
 * ## The cursor is OpenSearch's own sort values
 *
 * `search_after`, not `from`/`size`: deep paging with an offset re-scores and
 * re-sorts the whole prefix on every page, and gets slower the further a reader
 * scrolls. The cursor carries the last hit's sort values, every sort ends in
 * the document id, and the result is a total order — so an infinite scroll
 * cannot repeat a card or skip one.
 *
 * The cursor also carries a fingerprint of the query it was issued for. A
 * cursor replayed against different filters would otherwise resume a *new*
 * ordering at an old position, which reads as randomly missing results; instead
 * it is ignored and the first page is served.
 *
 * ## `search.index_rules` decides what is searched at all
 *
 * A type the administrator has turned off is removed from `types` before
 * anything else happens. `people` is removed *always* (`PUBLIC_SEARCH_TYPES`,
 * P65): the candidate index is maintained by the same indexer and read only by
 * `modules/dating`, and no config row may make a dating profile answer a
 * keyword search. A caller who names *only* unavailable types gets an empty
 * page rather than an error: they asked for a place that is closed, not for
 * something malformed.
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  coerceAttributeFilter,
  decodeCursor,
  encodeCursor,
  parseAttributeParam,
  rankFeaturedSlots,
  PUBLIC_SEARCH_TYPES,
  SearchQuerySchema,
  type AttributeFilterMapping,
  type SearchAttributeFilters,
  type SearchEntityType,
  type SearchFilterPanel,
  type SearchQuery,
  type SearchResponse,
  type SearchResultCard,
  type FlagPlatform,
} from '@jeiger/contracts';
import { z } from 'zod';

import {
  SPONSORED_UNITS,
  type ServedAdUnit,
  type SponsoredUnitsPort,
  type SponsoredUnitsRequest,
} from '../../ads/serving/sponsored-units.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { AttributeService } from '../../taxonomy/attributes/attribute.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { SearchAnalyticsService } from '../analytics/search-analytics.service.js';
import { FeaturedSlotService } from '../featured/featured-slot.service.js';
import { SearchIndexService, type SearchHit } from '../index/search-index.service.js';
import { buildSearchBody, type GeoPoint, type QueryBuildContext } from './query-builder.js';
import { toResultCard } from './result-card.presenter.js';

/** A query the caller can fix — a 400 by the time it reaches the controller. */
export class SearchQueryRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SearchQueryRejectedError';
  }
}

/** Who is asking — the request context a search is resolved in. */
export interface SearchContext {
  /** Alpha-2, from `request.geo`. Never a value the caller supplied. */
  readonly region?: string | undefined;
  readonly now?: Date;
  /**
   * P79 · the viewer, for the ads auction's sponsored results only — their
   * ad-free perk, their frequency caps, their public interests. Ranking never
   * reads it. Absent (an internal caller), no auction result is served.
   */
  readonly viewer?: SponsoredUnitsRequest['viewer'] | undefined;
  readonly client?:
    | (SponsoredUnitsRequest['client'] & { readonly platform?: FlagPlatform | undefined })
    | undefined;
}

/**
 * The cursor payload.
 *
 * `a` is OpenSearch's sort values for the last hit on the previous page; `f` is
 * the fingerprint of the query they belong to.
 */
const SearchCursorSchema = z
  .object({ a: z.array(z.unknown()).min(1), f: z.string().min(1) })
  .strict();

@Injectable()
export class SearchService {
  constructor(
    private readonly index: SearchIndexService,
    private readonly config: ConfigStore,
    private readonly attributes: AttributeService,
    private readonly categories: CategoryService,
    private readonly locations: LocationService,
    private readonly featured: FeaturedSlotService,
    private readonly analytics: SearchAnalyticsService,
    /*
     * P79 · `ADS-1`. `@Optional()`: the indexer composition root has no ads
     * module, and a search without it simply has no auction results.
     */
    @Optional() @Inject(SPONSORED_UNITS) private readonly ads?: SponsoredUnitsPort,
  ) {}

  /**
   * The HTTP entry point: flat parameters in, one validated search out.
   *
   * The two halves that cannot be validated by the DTO happen here. The
   * **attribute filters** arrive as `attr=field:value` strings and can only be
   * read once the attribute's catalogued kind is known, which needs a database
   * read; and the **cross-field rules** — a radius or a viewport but not both,
   * a distance sort with something to measure from, a date window that runs
   * forwards — are `SearchQuerySchema`'s refinements, so they are applied by
   * the schema every client already applies rather than restated in decorators.
   *
   * The catalogue is read once and handed to `search`, so a request does not
   * walk the taxonomy twice.
   */
  async searchFromParams(
    params: Record<string, unknown>,
    attr: readonly string[],
    context: SearchContext = {},
  ): Promise<SearchResponse> {
    const catalogue = await this.attributeCatalogue();
    const attributes = this.coerceAttrParams(attr, catalogue);

    const parsed = SearchQuerySchema.safeParse({
      ...params,
      ...(attributes === undefined ? {} : { attributes }),
    });
    if (!parsed.success) {
      throw new SearchQueryRejectedError(
        parsed.error.issues.map((issue) => issue.message).join('; '),
      );
    }

    return this.search(parsed.data, context, catalogue);
  }

  async search(
    query: SearchQuery,
    context: SearchContext = {},
    catalogue?: ReadonlyMap<string, AttributeFilterMapping>,
  ): Promise<SearchResponse> {
    const now = context.now ?? new Date();
    // An absent region drops its level out of the scope chain entirely, which
    // is not the same as a `region: undefined` key — `configScopeChain` reads
    // the presence of the field.
    const configContext: { region?: string } =
      context.region === undefined ? {} : { region: context.region };

    const types = await this.enabledTypes(query.types, configContext);
    if (types.length === 0) {
      return { items: [], nextCursor: null, hasMore: false, total: 0 };
    }

    const limit = await this.resolveLimit(query.limit, configContext);
    const point = await this.resolvePoint(query);
    const buildContext: QueryBuildContext = {
      point,
      radiusKm: query.near === undefined ? null : await this.resolveRadius(query, configContext),
      attributes: catalogue ?? (await this.attributeCatalogue()),
      typo: await this.config.get('search.typo_tolerance', configContext),
      bands: await this.config.get('search.time_of_day_bands', configContext),
      limit,
      searchAfter: this.resumeFrom(query),
      now,
    };

    const body = buildSearchBody(query, buildContext);
    const found = await this.index.search(types, body);

    // One extra hit was requested; its presence is the answer to "is there
    // another page", and it never reaches the caller.
    const page = found.hits.slice(0, limit);
    const hasMore = found.hits.length > limit;

    const sponsored =
      buildContext.searchAfter === null
        ? await this.sponsoredCards(query, types, point, now, context)
        : [];
    const sponsoredIds = new Set(sponsored.map((card) => card.id));

    const organic = page
      .filter((hit) => !sponsoredIds.has(hit.id))
      .map((hit) => toResultCard(hit, { point, sponsored: false, now }));

    const items = [...sponsored, ...organic];

    // Never awaited: a search must not fail because a counter could not move.
    void this.analytics.record({
      ...(query.q === undefined ? {} : { query: query.q }),
      types,
      resultCount: found.total,
      sponsoredCount: sponsored.length,
      sort: query.sort ?? 'relevance',
      filterCount: countFilters(query),
      hasGeo: point !== null,
      region: context.region ?? null,
      at: now,
    });

    return {
      items,
      nextCursor: hasMore ? cursorFor(page, query) : null,
      hasMore,
      total: found.total,
    };
  }

  /**
   * The filter panel, derived from the taxonomy (feature map §5).
   *
   * Served rather than compiled into each client, because the whole point of
   * `filter_mapping_json` is that an administrator adds an attribute and it
   * becomes a filter — a panel baked into three apps would need three
   * deployments to show it.
   *
   * Only `active` attributes with a mapping appear: an attribute a business can
   * still display but nobody may search on is exactly what a `null`
   * `filterMapping` means.
   */
  async filterPanel(categoryId?: string): Promise<SearchFilterPanel> {
    const groupIds =
      categoryId === undefined ? undefined : await this.attributeGroupsOf(categoryId);
    const tree = await this.attributes.tree({
      status: 'active',
      ...(groupIds === undefined ? {} : { groupIds }),
    });

    return {
      groups: tree
        .map((group) => ({
          key: group.key,
          label: group.label,
          filters: group.attributes
            .filter((attribute) => attribute.filterMapping !== null)
            .toSorted(
              (left, right) =>
                (left.filterMapping?.position ?? 0) - (right.filterMapping?.position ?? 0),
            )
            .map((attribute) => {
              const mapping = attribute.filterMapping as AttributeFilterMapping;
              return {
                field: mapping.field,
                label: attribute.label,
                kind: mapping.kind,
                control: mapping.control,
                options: attribute.options.map((option) => ({
                  key: option.key,
                  label: option.label,
                })),
              };
            }),
        }))
        // A group whose every attribute is display-only is not a panel section.
        .filter((group) => group.filters.length > 0),
    };
  }

  /* ---------------------------------------------------------------- private */

  /**
   * `attr=wifi:true` → `{ wifi: true }`, read through the catalogue.
   *
   * Every failure is a 400 rather than a filter quietly dropped. A caller who
   * asks for "dog friendly" and gets every listing back has been told something
   * false about the results, which is worse than being told their filter was
   * wrong — and it is the failure an unknown attribute would otherwise produce
   * silently after somebody retired one.
   */
  private coerceAttrParams(
    attr: readonly string[],
    catalogue: ReadonlyMap<string, AttributeFilterMapping>,
  ): SearchAttributeFilters | undefined {
    if (attr.length === 0) return undefined;

    const filters: Record<string, SearchAttributeFilters[string]> = {};
    for (const param of attr) {
      const parsedParam = parseAttributeParam(param);
      if (parsedParam === null) {
        throw new SearchQueryRejectedError(`"${param}" is not a filter of the form field:value.`);
      }

      const mapping = catalogue.get(parsedParam.field);
      if (mapping === undefined) {
        throw new SearchQueryRejectedError(
          `No filterable attribute is catalogued as "${parsedParam.field}".`,
        );
      }

      const value = coerceAttributeFilter(parsedParam.raw, mapping.kind);
      if (value === null) {
        throw new SearchQueryRejectedError(
          `"${parsedParam.raw}" is not a value the "${parsedParam.field}" filter takes.`,
        );
      }
      filters[parsedParam.field] = value;
    }
    return filters;
  }

  /**
   * The types actually searched: the public four, after `search.index_rules`.
   *
   * `people` is never among them whatever the rule says (P65, ADR-073): the
   * rule is the candidate index's maintenance switch, and `PUBLIC_SEARCH_TYPES`
   * is what keeps a dating profile out of a keyword search.
   */
  private async enabledTypes(
    requested: readonly SearchEntityType[] | undefined,
    configContext: { region?: string },
  ): Promise<SearchEntityType[]> {
    const rules = await this.config.get('search.index_rules', configContext);
    const candidates = requested ?? PUBLIC_SEARCH_TYPES;
    return candidates.filter(
      (type) => (PUBLIC_SEARCH_TYPES as readonly SearchEntityType[]).includes(type) && rules[type],
    );
  }

  private async resolveLimit(
    requested: number | undefined,
    configContext: { region?: string },
  ): Promise<number> {
    const [fallback, ceiling] = await Promise.all([
      this.config.get('search.default_result_count', configContext),
      this.config.get('search.max_result_count', configContext),
    ]);
    // Clamped rather than refused, the rule `LocationService.search` records: a
    // client asking for 500 wants "as many as you give", not a 400.
    return Math.min(requested ?? fallback, ceiling);
  }

  /**
   * The radius, clamped to the administrator's ceiling.
   *
   * Region-scoped, because `search.default_radius_km` and `search.max_radius_km`
   * both are: "nearby" is twenty minutes' drive everywhere and that is a very
   * different number of kilometres in Tokyo and in Montana.
   */
  private async resolveRadius(
    query: SearchQuery,
    configContext: { region?: string },
  ): Promise<number> {
    const [fallback, ceiling] = await Promise.all([
      this.config.get('search.default_radius_km', configContext),
      this.config.get('search.max_radius_km', configContext),
    ]);
    return Math.min(Math.max(query.radiusKm ?? fallback, 1), ceiling);
  }

  /**
   * Where the caller is measuring from.
   *
   * `near` is taken as given. A `locationId` contributes a point for the
   * *distance sort and the card's distance only* — the filter it drives is
   * `locationPath`, an administrative fact, because a circle over a city clips
   * its edges and spills into the next one.
   */
  private async resolvePoint(query: SearchQuery): Promise<GeoPoint | null> {
    if (query.near !== undefined) {
      return { lat: query.near.latitude, lon: query.near.longitude };
    }
    if (query.locationId === undefined) return null;

    try {
      const location = await this.locations.get(query.locationId);
      // The node's centroid, which is what a geo node has: a city is an area,
      // and `centroid` is the point `GEO-1` stores for it.
      return location.centroid === null
        ? null
        : { lat: location.centroid.latitude, lon: location.centroid.longitude };
    } catch {
      // An unknown location is a filter that matches nothing, which the
      // `locationPath` term already achieves. Failing the whole search would
      // turn a stale bookmark into an error page.
      return null;
    }
  }

  /** The catalogued filterable attributes, keyed by the field a caller names. */
  private async attributeCatalogue(): Promise<Map<string, AttributeFilterMapping>> {
    const tree = await this.attributes.tree({ status: 'active' });
    const catalogue = new Map<string, AttributeFilterMapping>();

    for (const group of tree) {
      for (const attribute of group.attributes) {
        if (attribute.filterMapping !== null) {
          catalogue.set(attribute.filterMapping.field, attribute.filterMapping);
        }
      }
    }
    return catalogue;
  }

  /**
   * Which attribute families a category claims.
   *
   * Through `CategoryService`, never `category_attribute_groups` — the edge
   * belongs to `modules/taxonomy` and this module may not read its tables.
   *
   * An unknown category widens to every group rather than failing the panel: a
   * filter sidebar is chrome, and a 500 there breaks a page that would
   * otherwise have rendered its results.
   */
  private async attributeGroupsOf(categoryId: string): Promise<string[] | undefined> {
    try {
      return await this.categories.attributeGroupIds(categoryId);
    } catch {
      return undefined;
    }
  }

  /**
   * `SRCH-5`'s pinned results, resolved through the index.
   *
   * Fetched by id with the same `searchable` filter every organic hit passes,
   * so a slot naming something that should not be in results contributes
   * nothing — the safe failure, and the one that needs no second table to stay
   * in step with the index.
   */
  private async sponsoredCards(
    query: SearchQuery,
    types: readonly SearchEntityType[],
    point: GeoPoint | null,
    now: Date,
    context: SearchContext = {},
  ): Promise<SearchResultCard[]> {
    const max = await this.config.get('search.featured_slots_max');
    const locationIds =
      query.locationId === undefined ? [] : await this.locationLineage(query.locationId);
    const editorial =
      max === 0 ? [] : await this.editorialSlots(query, types, locationIds, now, max);
    const auction = await this.auctionUnits(query, types, locationIds, now, context, editorial);
    const wanted: { entityId: string; impressionId: string | undefined }[] = [
      ...editorial.map((entry) => ({ entityId: entry.entityId, impressionId: undefined })),
      ...auction.map((unit) => ({ entityId: unit.subject.id, impressionId: unit.impressionId })),
    ];
    if (wanted.length === 0) return [];

    const found = await this.index.search(types, {
      size: wanted.length,
      query: {
        bool: {
          filter: [
            { term: { searchable: true } },
            { terms: { id: wanted.map((entry) => entry.entityId) } },
          ],
        },
      },
    });

    // Returned in the order the slots ranked — editorial first, then the
    // auction's — not the order OpenSearch chose.
    const byId = new Map(found.hits.map((hit) => [hit.id, hit]));
    return wanted.flatMap((entry) => {
      const hit = byId.get(entry.entityId);
      if (hit === undefined) return [];
      return [
        toResultCard(hit, {
          point,
          sponsored: true,
          now,
          ...(entry.impressionId === undefined ? {} : { ad: { impressionId: entry.impressionId } }),
        }),
      ];
    });
  }

  /** `SRCH-5`'s editorial slots, ranked. */
  private async editorialSlots(
    query: SearchQuery,
    types: readonly SearchEntityType[],
    locationIds: readonly string[],
    now: Date,
    max: number,
  ): Promise<{ type: SearchEntityType; entityId: string }[]> {
    const matched: { type: SearchEntityType; entityId: string }[] = [];
    for (const type of types) {
      const slots = await this.featured.liveSlots(type, now);
      const ranked = rankFeaturedSlots(slots, {
        entityType: type,
        ...(query.q === undefined ? {} : { query: query.q }),
        categoryIds: query.categoryIds ?? [],
        locationIds,
        at: now,
      });
      for (const slot of ranked) matched.push({ type, entityId: slot.entityId });
    }
    return matched.slice(0, max);
  }

  /**
   * P79 · `ADS-1`: the auction's sponsored results, after the editorial ones.
   * Only the types this search asked for, and never an entity an editorial
   * slot already pinned. The inventory (`ads.inventory.search.slots`) bounds
   * how many; `SPONSORED_UNITS` applies every other rule.
   */
  private async auctionUnits(
    query: SearchQuery,
    types: readonly SearchEntityType[],
    locationIds: readonly string[],
    now: Date,
    context: SearchContext,
    editorial: readonly { entityId: string }[],
  ): Promise<readonly ServedAdUnit[]> {
    if (this.ads === undefined || context.viewer === undefined) return [];
    const result = await this.ads.unitsFor({
      placement: 'search',
      viewer: context.viewer,
      facts: {
        country: context.region,
        ...(locationIds.length === 0 ? {} : { locationIds }),
        ...(query.q === undefined ? {} : { query: query.q }),
        ...(query.categoryIds === undefined ? {} : { categoryIds: query.categoryIds }),
        platform: context.client?.platform,
      },
      client: { ip: context.client?.ip, userAgent: context.client?.userAgent },
      excludeSubjectIds: editorial.map((entry) => entry.entityId),
      now,
    });
    return result.units.filter((unit) => (types as readonly string[]).includes(unit.subject.type));
  }

  /** A location and its ancestors, so a region slot fires on a city search. */
  private async locationLineage(locationId: string): Promise<string[]> {
    try {
      const path = await this.locations.ancestors(locationId);
      return path.map((node) => node.id);
    } catch {
      return [locationId];
    }
  }

  /** The `search_after` values from the cursor, if it belongs to this query. */
  private resumeFrom(query: SearchQuery): readonly unknown[] | null {
    const decoded = decodeCursor(SearchCursorSchema, query.cursor);
    if (decoded === null) return null;
    return decoded.f === fingerprintOf(query) ? decoded.a : null;
  }
}

function cursorFor(page: readonly SearchHit[], query: SearchQuery): string | null {
  const last = page.at(-1);
  /* c8 ignore next -- `hasMore` implies a full page, so there is a last hit. */
  if (last?.sort == null || last.sort.length === 0) return null;
  return encodeCursor({ a: last.sort, f: fingerprintOf(query) });
}

/**
 * A stable fingerprint of everything that decides the ordering.
 *
 * The cursor and the pagination are only valid for one query. Rather than
 * enumerate which fields matter — and get it wrong the next time a filter is
 * added — this hashes the whole query minus the two fields that are *about* the
 * paging rather than part of it.
 */
export function fingerprintOf(query: SearchQuery): string {
  const { cursor: _cursor, limit: _limit, ...rest } = query;
  return stableStringify(rest);
}

/**
 * `JSON.stringify` with every object's keys in a fixed order, at every depth.
 *
 * Written out rather than passed as `JSON.stringify`'s replacer array, which
 * looks like it would do this and does something else: a replacer array filters
 * keys *at every level*, so `{ attributes: { wifi: true } }` would lose `wifi`
 * — and two searches differing only in their attribute filters would share a
 * fingerprint, which is exactly the case the fingerprint exists to catch.
 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/**
 * How many filters a search carried, for the analytics row.
 *
 * The taxonomy-driven map counts as the number of attributes it names rather
 * than as one field: "a search with four filters" should mean the same thing
 * whether those filters are structural or catalogued.
 */
function countFilters(query: SearchQuery): number {
  const {
    q: _q,
    cursor: _cursor,
    limit: _limit,
    sort: _sort,
    types: _types,
    attributes,
    ...rest
  } = query;
  return (
    Object.values(rest).filter((value) => value !== undefined).length +
    Object.keys(attributes ?? {}).length
  );
}
