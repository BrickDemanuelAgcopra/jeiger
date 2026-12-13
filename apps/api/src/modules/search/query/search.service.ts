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
  type AdTracking,
  coerceAttributeFilter,
  decodeCursor,
  encodeCursor,
  hybridUsesVector,
  mergeInterpretation,
  parseAttributeParam,
  rankFeaturedSlots,
  rankingUsesSignals,
  PUBLIC_SEARCH_TYPES,
  SearchQuerySchema,
  type AttributeCategoryScope,
  type AttributeFilterMapping,
  type SearchAttributeFilters,
  type SearchHybrid,
  type SearchInterpretation,
  type InterpretedSearchResponse,
  type SearchEntityType,
  type SearchFilterPanel,
  type SearchQuery,
  type SearchRankingWeights,
  type SearchResponse,
  type SearchResultCard,
  type FlagPlatform,
} from '@jeiger/contracts';
import { z } from 'zod';

import {
  SPONSORED_UNITS,
  cardTrackingOf,
  type ServedAdUnit,
  type SponsoredUnitsPort,
  type SponsoredUnitsRequest,
} from '../../ads/serving/sponsored-units.port.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { AttributeService } from '../../taxonomy/attributes/attribute.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { SearchAnalyticsService } from '../analytics/search-analytics.service.js';
import { FeaturedSlotService } from '../featured/featured-slot.service.js';
import { SearchIndexService, type SearchHit } from '../index/search-index.service.js';
import { rankingSignatureOf, type SearchRankingPlan } from '../ranking/ranking-functions.js';
import { affinitySignature, ViewerAffinityService } from '../ranking/viewer-affinity.service.js';
import { EMPTY_VIEWER_AFFINITY } from '../ranking/viewer-affinity.registry.js';
import {
  buildHybridBody,
  buildSearchBody,
  type GeoPoint,
  type QueryBuildContext,
} from './query-builder.js';
import { NaturalLanguageQueryService } from './nl-query.service.js';
import { QueryEmbeddingService } from './query-embedding.service.js';
import {
  BUSINESS_DIGESTS,
  type BusinessDigestsPort,
} from '../../business/digest/business-digest.port.js';
import { decorateWithDigests } from './digest-decorator.js';
import { decorateWithCertifications } from './certified-decorator.js';
import {
  CERTIFIED_BUSINESSES,
  type CertifiedBusinessesPort,
} from '../../monetization/partners/partners.types.js';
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
   * Who is asking.
   *
   * P79 read it for the ads auction alone — the ad-free perk, the frequency
   * caps, the public interests — and said so. Since P83c `SRCH-4`'s `interest`
   * term reads `viewer.userId` too, through `ViewerAffinityService` and nothing
   * else: a search still never sees a profile, a like or an RSVP, only the
   * taxonomy ids a contributing module chose to answer with.
   *
   * Absent (an internal caller, or anybody logged out), no auction result is
   * served and the `interest` term is simply not built.
   */
  readonly viewer?: SponsoredUnitsRequest['viewer'] | undefined;
  readonly client?:
    | (SponsoredUnitsRequest['client'] & { readonly platform?: FlagPlatform | undefined })
    | undefined;
}

/**
 * The cursor payload, in one of two shapes.
 *
 * `f` is the fingerprint of the query it belongs to, in both. What differs is
 * how the next page is found, and **that is forced by the query shape rather
 * than chosen**:
 *
 *  - `a` — OpenSearch's sort values for the last hit (`search_after`). The
 *    keyword query's cursor, exact and unbounded, because every sort ends in
 *    the document id and the order is therefore total.
 *  - `o` — an offset. The `hybrid` query's cursor, because `hybrid` **refuses**
 *    `_score` beside any other sort criterion and `_score` alone is not a total
 *    order, so `search_after` is not available at all. Paging is `from`/`size`
 *    bounded by `search.hybrid.paginationDepth`.
 *
 * A cursor carries its shape, and `fingerprintOf` carries the **mode**, so a
 * cursor minted under one is never resumed under the other — which would resume
 * a *different ordering* at an old position and read as results randomly
 * missing. See `resumeFrom`.
 */
const SearchCursorSchema = z.union([
  z.object({ a: z.array(z.unknown()).min(1), f: z.string().min(1) }).strict(),
  z.object({ o: z.int().positive(), f: z.string().min(1) }).strict(),
]);

/**
 * Which query shape a search ran, and therefore which cursor it minted.
 *
 * Part of the fingerprint: an administrator flipping `search.hybrid.enabled`
 * mid-scroll, or an embedding that could not be reproduced on page two, both
 * change the ordering underneath a reader. Naming the mode is what turns that
 * from "results silently went missing" into "the cursor does not belong to this
 * query".
 */
type SearchMode = 'keyword' | 'hybrid';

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
    /*
     * P83b · `SRCH-2`. `@Optional()` for the reason the ads port is: a
     * composition root that builds the search graph without the query-side
     * semantic services must run a keyword search, not refuse to start. Its
     * absence is one of the ways `resolveSemantic` answers `keyword`.
     */
    @Optional() private readonly queryEmbeddings?: QueryEmbeddingService,
    @Optional() private readonly naturalLanguage?: NaturalLanguageQueryService,
    /*
     * P83c · `SRCH-4`. `@Optional()` for the same reason again: a graph built
     * without it ranks on the five terms that need no viewer, which is exactly
     * what a logged-out search already does.
     */
    @Optional() private readonly affinity?: ViewerAffinityService,
    /*
     * P84b · `BIZ-6`. `@Optional()` again, and the same argument a third time:
     * a graph built without `BusinessModule` serves cards with their matched
     * fragments, which is what every card looked like before this existed.
     */
    @Optional() @Inject(BUSINESS_DIGESTS) private readonly digests?: BusinessDigestsPort,
    /*
     * TASK-106o · q1101. The Certified Partner badge, asked per page and never
     * indexed. `@Optional()`: a graph without the program certifies nobody.
     */
    @Optional()
    @Inject(CERTIFIED_BUSINESSES)
    private readonly certified?: CertifiedBusinessesPort,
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
    /**
     * `SRCH-2`: interpret `q` as a sentence before searching it.
     *
     * Opt-in per request rather than automatic, because it is a model call on
     * the hottest read path — the client that wants it is the one that will
     * render the chips back, and a client that does not ask keeps the search it
     * has always had.
     */
    naturalLanguage = false,
  ): Promise<InterpretedSearchResponse> {
    const catalogue = await this.attributeCatalogue();
    const attributes = this.coerceAttrParams(attr, catalogue);

    const shaped = { ...params, ...(attributes === undefined ? {} : { attributes }) };

    /*
     * The interpretation is merged **before** validation, so its filters are
     * checked by exactly the schema every other filter is — including the
     * cross-field rules. A phrase that infers a combination `SearchQuerySchema`
     * refuses is a 400 like any other, rather than a query the builder would
     * have to special-case.
     */
    const interpretation = naturalLanguage ? await this.interpret(shaped, context) : null;
    const merged = interpretation === null ? shaped : mergeInterpretation(shaped, interpretation);

    const parsed = SearchQuerySchema.safeParse(merged);
    if (!parsed.success) {
      throw new SearchQueryRejectedError(
        parsed.error.issues.map((issue) => issue.message).join('; '),
      );
    }

    const response = await this.search(parsed.data, context, catalogue);
    // Returned so a client can show what was assumed and let the reader take it
    // back off; absent when nothing was interpreted, so an ordinary search
    // carries no extra field.
    return interpretation === null ? response : { ...response, interpreted: interpretation };
  }

  /** The natural-language parse, or `null` for every way of not having one. */
  private async interpret(
    shaped: Record<string, unknown>,
    context: SearchContext,
  ): Promise<SearchInterpretation | null> {
    const phrase = shaped['q'];
    if (this.naturalLanguage === undefined || typeof phrase !== 'string') return null;

    return this.naturalLanguage.interpret(
      phrase,
      {
        ...(context.viewer?.userId === undefined ? {} : { userId: context.viewer.userId }),
        audience: 'consumer',
        ...(context.region === undefined ? {} : { country: context.region }),
      },
      context.region,
    );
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

    /*
     * `SRCH-2`. The vector is resolved **before** the build context, because
     * whether there is one decides which query shape runs — and because a
     * cursor that says `hybrid` must be honoured or abandoned rather than
     * silently resumed as a keyword search.
     */
    const semantic = await this.resolveSemantic(query, configContext);

    /*
     * `SRCH-4`. Resolved before the build context for the same reason the
     * vector is: it decides the ordering, so it decides which cursors are still
     * positions in it — `fingerprintOf` carries its signature.
     */
    const ranking = await this.resolveRanking(point, now, configContext, context);

    const buildContext: QueryBuildContext = {
      point,
      radiusKm: query.near === undefined ? null : await this.resolveRadius(query, configContext),
      attributes: catalogue ?? (await this.attributeCatalogue()),
      typo: await this.config.get('search.typo_tolerance', configContext),
      bands: await this.config.get('search.time_of_day_bands', configContext),
      ranking,
      limit,
      searchAfter: null,
      now,
    };

    const rankingSignature = ranking?.signature ?? '';
    const resumed = this.resumeFrom(query, semantic.mode, rankingSignature);
    if (resumed === 'abandoned') {
      // A hybrid cursor whose vector could not be reproduced. Ending the scroll
      // is the honest answer: resuming a *different* ordering at an old
      // position reads as results randomly missing, and re-serving page one
      // reads as an infinite scroll that jumped to the top.
      return { items: [], nextCursor: null, hasMore: false, total: 0 };
    }

    const offset = resumed?.offset ?? 0;
    const body =
      semantic.mode === 'hybrid' && semantic.vector !== null
        ? buildHybridBody(query, buildContext, semantic.hybrid, semantic.vector, offset)
        : buildSearchBody(query, { ...buildContext, searchAfter: resumed?.searchAfter ?? null });

    const found = await this.index.search(types, body);

    // One extra hit was requested; its presence is the answer to "is there
    // another page", and it never reaches the caller.
    const page = found.hits.slice(0, limit);
    const deeper = found.hits.length > limit;
    // The hybrid query cannot page past its declared depth, so a reader who has
    // reached it has reached the end of what this shape can answer.
    const hasMore =
      semantic.mode === 'hybrid'
        ? deeper && offset + limit < semantic.hybrid.paginationDepth
        : deeper;

    const firstPage = offset === 0 && resumed?.searchAfter === undefined;
    const sponsored = firstPage ? await this.sponsoredCards(query, types, point, now, context) : [];
    const sponsoredIds = new Set(sponsored.map((card) => card.id));

    const organic = page
      .filter((hit) => !sponsoredIds.has(hit.id))
      .map((hit) => toResultCard(hit, { point, sponsored: false, now }));

    // `BIZ-6`'s AI snippet and §9's popular offerings, in one batched read for
    // the whole page — never one per card. See `digest-decorator.ts`.
    // TASK-106o: the Certified Partner badge, the same way. See `certified-decorator.ts`.
    const items = await decorateWithCertifications(
      await decorateWithDigests([...sponsored, ...organic], this.digests),
      this.certified,
    );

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
      nextCursor: hasMore
        ? this.cursorFor(page, query, semantic.mode, rankingSignature, offset + limit)
        : null,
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
    const scope = categoryId === undefined ? undefined : await this.attributeScopeOf(categoryId);
    const tree = await this.attributes.tree({
      status: 'active',
      ...(scope === undefined ? {} : { scope }),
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
   * Which attribute families — and, inside them, which attributes — a category
   * is asked about, over the category and its ancestors (TASK-291): a filter
   * panel for Barbers offers the Beauty & Spas filters and no restaurant's.
   *
   * Through `CategoryService`, never `category_attribute_groups` or
   * `category_attributes` — the edges belong to `modules/taxonomy` and this
   * module may not read its tables.
   *
   * A failed read widens to every group rather than failing the panel: a
   * filter sidebar is chrome, and a 500 there breaks a page that would
   * otherwise have rendered its results.
   */
  private async attributeScopeOf(categoryId: string): Promise<AttributeCategoryScope | undefined> {
    try {
      return await this.categories.attributeScope(categoryId);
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
    const wanted: { entityId: string; ad: AdTracking | undefined }[] = [
      ...editorial.map((entry) => ({ entityId: entry.entityId, ad: undefined })),
      ...auction.map((unit) => ({
        entityId: unit.subject.id,
        // P101d · a Showcase's call-tracking number; P101g · its creative (ADR-144, ADR-145).
        ad: cardTrackingOf(unit),
      })),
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
          ...(entry.ad === undefined ? {} : { ad: entry.ad }),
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

  /**
   * `SRCH-2`: whether this search runs the hybrid query, and with what vector.
   *
   * Five ways to answer `keyword`, and they are four different people's
   * decisions plus one accident: the **caller** asked for no text or for an
   * ordering the blend cannot produce (a hybrid query carries no sort at all);
   * the **administrator** left `search.hybrid` off or weighted the vector half
   * at zero, or left `search.vector` off so there is no field; the **vendor**
   * did not answer in time; and this process may simply have been composed
   * without the query-side services. Every one of them is a keyword search,
   * which is what this platform did before P83b — so the degradation has no
   * user-visible failure mode at all.
   *
   * `hybridUsesVector` also keeps out the case a blend of zero would produce: a
   * `hybrid` query with one meaningful sub-query and `min_max` normalization
   * scores every hit `1.0`, because the minimum and maximum of one list are the
   * same number.
   */
  private async resolveSemantic(
    query: SearchQuery,
    configContext: { region?: string },
  ): Promise<{
    mode: SearchMode;
    hybrid: SearchHybrid;
    vector: readonly number[] | null;
  }> {
    const hybrid = await this.config.get('search.hybrid', configContext);

    // Relevance is the only ordering the blend produces. A caller who asked to
    // sort by distance, rating, price or recency has stated the ordering, and a
    // hybrid query — which cannot carry a sort at all — could not honour it.
    const ranksByRelevance = (query.sort ?? 'relevance') === 'relevance';

    if (
      this.queryEmbeddings === undefined ||
      query.q === undefined ||
      !ranksByRelevance ||
      !hybridUsesVector(hybrid)
    ) {
      return { mode: 'keyword', hybrid, vector: null };
    }

    const vectorSettings = await this.config.get('search.vector');
    const vector = await this.queryEmbeddings.vectorFor(query.q, hybrid, vectorSettings);
    return { mode: vector === null ? 'keyword' : 'hybrid', hybrid, vector };
  }

  /**
   * Where the previous page left off, if the cursor belongs to *this* query in
   * *this* mode.
   *
   * Three answers, and the third is the one worth reading twice:
   *
   *  - `null` — no cursor, or one for a different query. Serve page one, which
   *    is what a stale bookmark should get.
   *  - a position — resume.
   *  - `'abandoned'` — the cursor named `hybrid` and this request could not
   *    produce a vector (the cache expired, the vendor is down, an operator
   *    turned the blend off mid-scroll). **The scroll ends.** Resuming as a
   *    keyword search would resume a different ordering at an old position and
   *    read as results randomly missing; re-serving page one would read as an
   *    infinite scroll that jumped to the top. Ending it is the only answer
   *    that is not a lie about what the reader is looking at.
   */
  private resumeFrom(
    query: SearchQuery,
    mode: SearchMode,
    ranking: string,
  ): { searchAfter?: readonly unknown[]; offset?: number } | 'abandoned' | null {
    const decoded = decodeCursor(SearchCursorSchema, query.cursor);
    if (decoded === null) return null;

    if ('o' in decoded) {
      if (decoded.f !== fingerprintOf(query, 'hybrid', ranking)) return null;
      return mode === 'hybrid' ? { offset: decoded.o } : 'abandoned';
    }

    return decoded.f === fingerprintOf(query, mode, ranking) ? { searchAfter: decoded.a } : null;
  }

  /** The cursor for the next page, in the shape this mode's query can resume. */
  private cursorFor(
    page: readonly SearchHit[],
    query: SearchQuery,
    mode: SearchMode,
    ranking: string,
    nextOffset: number,
  ): string | null {
    if (mode === 'hybrid') {
      return encodeCursor({ o: nextOffset, f: fingerprintOf(query, mode, ranking) });
    }

    const last = page.at(-1);
    /* c8 ignore next -- `hasMore` implies a full page, so there is a last hit. */
    if (last?.sort == null || last.sort.length === 0) return null;
    return encodeCursor({ a: last.sort, f: fingerprintOf(query, mode, ranking) });
  }

  /**
   * `SRCH-4`: the ranking this search runs under, or `null` for none.
   *
   * Three ways to answer `null`, and they are one decision, one non-decision
   * and one accident: **nobody has written `ranking.weights`**, which is every
   * deployment on the day it ships and is why the key has no default; an
   * administrator has written one with **every term at zero**, which says "rank
   * by relevance" in the vocabulary they were given; and the row is present but
   * no longer satisfies its schema, which `ConfigStore` already logs and skips.
   * All three produce the search this platform ran before `SRCH-4` — a
   * degradation with no user-visible failure mode, which is the posture every
   * model call on this path already takes.
   *
   * A graph composed without `ViewerAffinityService` is **not** one of them: it
   * still ranks, on the five terms that need no viewer, exactly as a logged-out
   * search does.
   *
   * The scales and the rating ceiling are read **whether or not** a weight uses
   * them, because they are cheap cached config reads and branching on which
   * terms are non-zero would put the catalogue's shape in two places.
   */
  private async resolveRanking(
    point: GeoPoint | null,
    now: Date,
    configContext: { region?: string },
    context: SearchContext,
  ): Promise<SearchRankingPlan | null> {
    const weights = await this.rankingWeights(configContext);
    if (!rankingUsesSignals(weights)) return null;

    const [scales, ratingScaleMax] = await Promise.all([
      this.config.get('ranking.scales', configContext),
      this.config.get('review.rating_scale_max'),
    ]);

    const affinity =
      this.affinity === undefined
        ? EMPTY_VIEWER_AFFINITY
        : await this.affinity.affinityOf(context.viewer?.userId);

    return {
      weights,
      scales,
      ratingScaleMax,
      affinity,
      point,
      now,
      signature: rankingSignatureOf(weights, scales, ratingScaleMax, affinitySignature(affinity)),
    };
  }

  /** `ranking.weights`, or `null` when nobody has set them — the ads posture. */
  private async rankingWeights(configContext: {
    region?: string;
  }): Promise<SearchRankingWeights | null> {
    try {
      return await this.config.get('ranking.weights', configContext);
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }
}

/**
 * A stable fingerprint of everything that decides the ordering.
 *
 * The cursor and the pagination are only valid for one query. Rather than
 * enumerate which fields matter — and get it wrong the next time a filter is
 * added — this hashes the whole query minus the two fields that are *about* the
 * paging rather than part of it.
 *
 * **The mode is part of it** (P83b). A keyword search and a hybrid search of
 * the identical query are two different orderings, so a cursor from one is not
 * a position in the other — and without the mode in the fingerprint, flipping
 * `search.hybrid.enabled` mid-scroll would resume a stranger's ordering at this
 * reader's position.
 *
 * **So is the ranking** (P83c). The same argument, for the third thing that
 * decides an order — and the one that can change without anybody touching the
 * query *or* a setting, because a reader who joins a group has changed their
 * own `interest` term. `rankingSignatureOf` covers the weights, the scales, the
 * rating ceiling and the viewer's affinity; it is `''` where no ranking runs,
 * so a deployment that has written no weights mints exactly the fingerprints it
 * minted before, and every cursor open across the deploy still resumes.
 *
 * The signature goes **beside** the stringified query rather than into it:
 * `rest` is the caller's own parameters, and a viewer dimension folded in there
 * would be indistinguishable from a filter in a body somebody is debugging.
 */
export function fingerprintOf(
  query: SearchQuery,
  mode: SearchMode = 'keyword',
  ranking = '',
): string {
  const { cursor: _cursor, limit: _limit, ...rest } = query;
  return `${mode}:${ranking}:${stableStringify(rest)}`;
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
