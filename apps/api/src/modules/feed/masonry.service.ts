/**
 * The masonry home feed (`HOME-1`, `HOME-2`, `HOME-3`, `HOME-7`; PDD §7).
 *
 * PDD §7's four points, in order, and this file is where they meet. The three
 * *rules* — the formula, the shuffle, the arrangement — are pure functions in
 * `@jeiger/contracts`; what is here is the orchestration, and five decisions in
 * it are worth reading before changing anything.
 *
 * ## 1. The ordering is built once, not once per page
 *
 * A page is a **slice of a cached sequence**, not a query with an offset. The
 * feed ranks and arranges a whole pool of `feed.max_ranked_items`, stores the
 * result under the day's seed, and pages by position.
 *
 * That is not an optimisation, it is what makes the acceptance criteria true.
 * `arrangeMasonry` enforces two *spacing* rules — one featured card in every
 * `masonry_featured_ratio`, never two cards of one business adjacent — and
 * spacing is a property of a sequence, not of a page. Arranged per page, 1-in-6
 * would become 1-in-6-per-page and the last card of one page would happily sit
 * beside the first of the next from the same shop. Built whole, both rules hold
 * across every boundary for free, and the cursor is a position rather than a
 * keyset predicate that has to reproduce the ranking in SQL.
 *
 * ## 2. The feed is per *place*, not per person
 *
 * The proximity anchor is the request's coordinates **rounded to
 * {@link ANCHOR_PRECISION} decimal places** — about eleven kilometres — and the
 * same rounded point is what keys the cache. Both come from one value, so the
 * ordering a reader is served is always the ordering their anchor produced.
 *
 * An exact per-person anchor would make every reader's ordering unique, which
 * means no cache, a full rank per request, and — worse — a cursor that stops
 * resolving the moment somebody walks down the street. A home feed is a
 * neighbourhood's, and this is that sentence made mechanical.
 *
 * ## 3. A cursor names a seed, and that is how midnight works
 *
 * The cached ordering is keyed by the *seed*, so it outlives the seed's own
 * rotation. A reader who started before a rotation keeps reading their
 * ordering — their cursor names that seed and the entry is still there — while
 * a reader arriving after gets the new one. `lastScore` is the check: if the
 * card at the named position no longer scores what the cursor says, the
 * sequence was rebuilt underneath and the feed restarts from the top rather
 * than serving a page from a different arrangement.
 *
 * ## 4. Eligibility is re-checked at hydration, never trusted from the cache
 *
 * The ordering is a snapshot up to `feed.order_cache_seconds` old.
 * `ProductFeedPort.cards` re-applies the `active` / `published` filter, and a
 * card that no longer qualifies is **dropped** from the page. A product
 * archived — or a listing suspended by Trust & Safety — must leave the feed
 * within a request, not within a cache window.
 *
 * A dropped card shortens the page rather than pulling one forward from the
 * next: the cursor is still the last *ordered* position, so nothing is skipped
 * and nothing repeats. A page of nineteen is a page of nineteen.
 *
 * ## 5. `can()` is asked once per page, not once per card
 *
 * Every gate in `PRODUCT_CARD_ACTION_FEATURE_KEYS` is a property of the
 * *caller* — `gift.send`, `event.create.meetup`, `event.create.date` — so
 * twenty cards would be twenty identical decisions. `canAll` peeks (never
 * consumes: rendering a screen must not spend an allowance) and the answers
 * travel once, in the page envelope.
 *
 * ## 6. Sponsored cards are placed per page, after the slice (P79)
 *
 * `HOME-1`'s `featured` is part of the cached *ordering*; an advertisement is
 * not — it depends on the viewer (ad-free, frequency caps) and on a budget
 * that moves every impression, so it can never be cached with the order. Each
 * page asks `SPONSORED_UNITS` for `home_masonry` units, hydrates them through
 * the same `PRODUCT_FEED` read, labels them `sponsored: true` with their
 * `ad.impressionId`, and interleaves them with `interleaveSponsored` — never
 * first, spread evenly. The cursor still names the last *organic* position, so
 * pagination is exactly what it was.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  MASONRY_GLOBAL_REGION,
  interleaveSponsored,
  PRODUCT_CARD_ACTIONS,
  PRODUCT_CARD_ACTION_FEATURE_KEYS,
  PRODUCT_CARD_ACTION_QUOTA_KEYS,
  productCardActionDecision,
  MasonryCursorSchema,
  allow,
  arrangeMasonry,
  buildDeepLinks,
  decodeCursor,
  encodeCursor,
  gateOutcome,
  rankMasonryCandidates,
  venueKindOf,
  venueKindsFromSlugs,
  type ConfigContext,
  type Decision,
  type FeedRules,
  type FlagContext,
  type MasonryActions,
  type MasonryCard,
  type MasonryImage,
  type MasonryPage,
  type ProductCardAction,
  type FlagPlatform,
  type VenueKind,
  type VenueType,
} from '@jeiger/contracts';

import {
  SPONSORED_UNITS,
  cardTrackingOf,
  type ServedAdUnit,
  type SponsoredUnitsPort,
} from '../ads/serving/sponsored-units.port.js';
import {
  PRODUCT_FEED,
  type FeedAnchor,
  type ProductFeedPort,
} from '../business/products/product-feed.port.js';
import {
  PAYOUT_ACCOUNTS,
  type PayoutAccountsPort,
} from '../commerce/connect/payout-accounts.port.js';
import { ConfigStore } from '../config/config-store.service.js';
import { CategoryService } from '../taxonomy/categories/category.service.js';
import { VenueTypeService } from '../taxonomy/venue-types/venue-type.service.js';
import {
  drawableUnasked,
  MEDIA_CARDS,
  type MediaCardsPort,
} from '../content/media/media-cards.port.js';
import { EntitlementResolver } from '../entitlement/can/entitlement-resolver.service.js';
import type { EntitlementContext } from '../entitlement/can/entitlement-context.js';
import { FlagsService } from '../flags/flags.service.js';
import { FeedOrderCache, type OrderedCard } from './feed-order.cache.js';
import { MasonrySeedService } from './masonry-seed.service.js';
import { FeedRulesService } from './feed-rules.service.js';
import { FeedSectionRegistry } from './feed-section.registry.js';
import { toMasonryImage, visitUrlOf } from './feed.presenter.js';

/**
 * Decimal places the proximity anchor is rounded to.
 *
 * One — about eleven kilometres of latitude. The granularity at which two
 * readers share an ordering, and therefore a cache entry. See decision 2 above.
 */
export const ANCHOR_PRECISION = 1;

/** Thrown when `masonry_home_v2` is off. Mapped to a 403 with `reason: 'flag'`. */
export class FeedDisabledError extends Error {
  constructor() {
    super('The masonry home feed is not available in this build.');
    this.name = 'FeedDisabledError';
  }
}

/** What the controller hands over. Every field established by the server. */
export interface MasonryRequest {
  /** The caller, or `null` for a logged-out visitor. `HOME-1` is a public page. */
  readonly principal: { id: string; userType?: string; roles?: readonly string[] } | null;
  /** `request.geo`, written by `GeoContextMiddleware`. Never a query parameter. */
  readonly geo: { country?: string; city?: string; latitude?: number; longitude?: number };
  /** The flag context the controller built from the request. */
  readonly flagContext: FlagContext;
  /** The `can()` context the controller built from the request. */
  readonly entitlementContext: EntitlementContext;
  /** Narrow to one `TAX-1` category. */
  readonly categoryId?: string | undefined;
  /** P90: the language the CMS bands are written in, when the reader asked for one. */
  readonly locale?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
  /** Passed in so a test can move it and two calls cannot straddle midnight. */
  readonly now: Date;
  /** P79: for the sponsored cards' anonymous viewer key and platform targeting. Never stored. */
  readonly client?: {
    readonly ip?: string | undefined;
    readonly userAgent?: string | undefined;
    readonly platform?: FlagPlatform | undefined;
  };
}

@Injectable()
export class MasonryService {
  private readonly logger = new Logger(MasonryService.name);

  constructor(
    @Inject(PRODUCT_FEED) private readonly products: ProductFeedPort,
    @Inject(MEDIA_CARDS) private readonly media: MediaCardsPort,
    private readonly flags: FlagsService,
    private readonly rules: FeedRulesService,
    private readonly seeds: MasonrySeedService,
    private readonly orders: FeedOrderCache,
    private readonly sections: FeedSectionRegistry,
    private readonly entitlements: EntitlementResolver,
    private readonly config: ConfigStore,
    /*
     * P79 · `ADS-1`, `ADS-2`. `@Optional()` for the composition root without
     * the ads module; the feed then simply carries no advertising.
     */
    @Optional() @Inject(SPONSORED_UNITS) private readonly ads?: SponsoredUnitsPort,
    /*
     * TASK-193 · `HOME-3`, PRD §12 q1302. `@Optional()` for a composition root
     * without commerce; the page then carries no payability set, and Gift this
     * behaves as it did before (the checkout's worded 409).
     */
    @Optional() @Inject(PAYOUT_ACCOUNTS) private readonly payouts?: PayoutAccountsPort,
    /*
     * TASK-249 · `HOME-1`, `TAX-1`. The taxonomy is `@Global()`; `@Optional()`
     * only so a hand-built service in a unit test needs no tree, and then a
     * filter is the one category, as before.
     */
    @Optional()
    @Inject(CategoryService)
    private readonly categories?: Pick<CategoryService, 'list' | 'ancestors'>,
    /*
     * TASK-251 · `HOME-3`. The venue types a listing offers make it a venue
     * too; `@Optional()` for a hand-built service, which then reads kinds from
     * categories alone.
     */
    @Optional()
    @Inject(VenueTypeService)
    private readonly venueTypes?: Pick<VenueTypeService, 'getMany'>,
  ) {}

  /**
   * TASK-251 (PRD §12 q1479): each listing on the page that is a venue, and
   * which kind — from its categories and their ancestors through
   * `event.occasion_category_kinds`, and from the venue types it offers. One
   * ancestor read per distinct category on the page; a failed read leaves
   * that listing unmarked rather than failing the feed (the card then shows
   * only Create Meetup Event and Set Up a Date, as before).
   */
  private async venueKindsFor(
    rows: Iterable<{
      readonly businessId: string;
      readonly businessCategoryIds?: readonly string[];
      readonly offeredVenueTypeIds?: readonly string[];
    }>,
    region: string,
  ): Promise<Map<string, VenueKind>> {
    const out = new Map<string, VenueKind>();
    const list = [...rows];
    if (list.length === 0) return out;
    try {
      const map = await this.config.get('event.occasion_category_kinds', scopeOf(region));
      const categories = this.categories;
      const categoryIds = new Set(list.flatMap((row) => row.businessCategoryIds ?? []));
      const slugsOf = new Map<string, string[]>();
      if (categories !== undefined) {
        await Promise.all(
          [...categoryIds].map(async (id) => {
            const path = await categories.ancestors(id);
            slugsOf.set(
              id,
              path.map((node) => node.slug),
            );
          }),
        );
      }
      const typeIds = [...new Set(list.flatMap((row) => row.offeredVenueTypeIds ?? []))];
      const types =
        this.venueTypes === undefined || typeIds.length === 0
          ? new Map<string, VenueType>()
          : await this.venueTypes.getMany(typeIds);
      for (const row of list) {
        const slugs = (row.businessCategoryIds ?? []).flatMap((id) => slugsOf.get(id) ?? []);
        const kinds: VenueKind[] = venueKindsFromSlugs(slugs, map);
        for (const typeId of row.offeredVenueTypeIds ?? []) {
          const type = types.get(typeId);
          if (type?.status === 'active') kinds.push(type.kind);
        }
        const kind = venueKindOf(kinds);
        if (kind !== null) out.set(row.businessId, kind);
      }
    } catch (error) {
      this.logger.warn(`Venue kinds unreadable: ${String(error)}`);
    }
    return out;
  }

  /**
   * The category and everything filed below it, at most three levels down.
   *
   * The launch tree is two levels (`Venues & Spaces` → `Function rooms`), so a
   * filter on a root must reach the products filed under its kinds. A failed
   * read narrows to the one id rather than failing the home page.
   */
  private async categorySubtree(categoryId: string): Promise<string[]> {
    const categories = this.categories;
    if (categories === undefined) return [categoryId];
    const ids = [categoryId];
    let level = [categoryId];
    try {
      for (let depth = 0; depth < 3 && level.length > 0; depth += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one level after another.
        const children = await Promise.all(level.map((parentId) => categories.list({ parentId })));
        level = children.flat().map((row) => row.id);
        ids.push(...level);
      }
    } catch (error) {
      this.logger.warn(`Category subtree of ${categoryId} unreadable: ${String(error)}`);
      return [categoryId];
    }
    return ids;
  }

  async page(request: MasonryRequest): Promise<MasonryPage> {
    // Step 0 — the whole v2 feed is behind one flag (PDD §19 rolls it 10% →
    // 100%). Checked before anything else is resolved, because a build where
    // this is off should cost a Redis `MGET` and nothing more.
    if (!(await this.flags.isOn('masonry_home_v2', request.flagContext))) {
      throw new FeedDisabledError();
    }

    const region = request.geo.country ?? MASONRY_GLOBAL_REGION;
    const rules = await this.rules.rulesFor(region);
    const anchorKey = this.anchorKeyFor(request.geo, rules);
    const categoryKey = request.categoryId ?? 'all';
    const limit = Math.min(request.limit ?? rules.pageSize, rules.pageSize * 5);

    const cursor = decodeCursor(MasonryCursorSchema, request.cursor);
    const currentSeed = await this.seeds.seedFor(region, utcDay(request.now));
    // A cursor's own seed wins: it names the ordering the reader is part-way
    // through, and that entry may well still be cached after a rotation.
    const seed = cursor?.seed ?? currentSeed;

    const orderKey = { seed, region, anchorKey, categoryKey };
    const order =
      (await this.orders.read(orderKey)) ?? (await this.buildOrder(orderKey, request, rules, seed));

    const start = positionAfter(order, cursor);
    const window = order.slice(start, start + limit);

    const [organic, actions, sections] = await Promise.all([
      this.hydrate(window, region),
      this.actionsFor(request.entitlementContext),
      this.sections.sectionsFor({
        region,
        locationId: null,
        ...(request.locale === undefined ? {} : { locale: request.locale }),
      }),
    ]);
    const items = interleaveSponsored(organic, await this.sponsoredCards(request, organic, region));
    const payableBusinessIds = await this.payableBusinessesFor(items, actions, request.flagContext);

    const last = window.at(-1);
    const hasMore = start + window.length < order.length;

    return {
      items,
      // The cursor is the last *ordered* position, not the last card served —
      // so a card dropped at hydration is skipped rather than served again.
      nextCursor:
        hasMore && last !== undefined
          ? encodeCursor({ seed, lastScore: last.score, lastProductId: last.productId })
          : null,
      hasMore,
      columns: rules.columns,
      actions,
      sections,
      region,
      ...(payableBusinessIds === undefined ? {} : { payableBusinessIds }),
    };
  }

  /* ---------------------------------------------------------------- private */

  /**
   * This page's sponsored product cards (decision 6). Never throws — an
   * advertisement is the last thing that should cost a reader their home page.
   */
  private async sponsoredCards(
    request: MasonryRequest,
    organic: readonly MasonryCard[],
    region: string,
  ): Promise<MasonryCard[]> {
    if (this.ads === undefined || organic.length === 0) return [];
    try {
      const { units } = await this.ads.unitsFor({
        placement: 'home_masonry',
        viewer: {
          ...(request.principal === null ? {} : { userId: request.principal.id }),
          entitlement: request.entitlementContext,
          flags: request.flagContext,
        },
        facts: {
          country: request.geo.country,
          ...(request.categoryId === undefined ? {} : { categoryIds: [request.categoryId] }),
          platform: request.client?.platform,
        },
        client: { ip: request.client?.ip, userAgent: request.client?.userAgent },
        excludeSubjectIds: organic.map((card) => card.productId),
        now: request.now,
      });
      /*
       * A product belongs to a business, so a `featured_masonry` unit is a
       * business's — or (P101c) an organization's Spotlight of a location's
       * product, which P101g found this filter had been dropping: the card is
       * hydrated from the product's own listing either way. P87a's organizer
       * may buy only an Event Boost, and a unit of theirs is no card here.
       */
      const products = units.filter(
        (unit) =>
          unit.subject.type === 'product' &&
          (unit.owner.type === 'business' || unit.owner.type === 'organization'),
      );
      if (products.length === 0) return [];
      const cards = await this.hydrate(
        products.map((unit) => ({
          productId: unit.subject.id,
          businessId: unit.owner.type === 'business' ? unit.owner.id : (unit.locationId ?? ''),
          featured: false,
          score: 0,
        })),
        region,
      );
      const byProduct = new Map<string, ServedAdUnit>(
        products.map((unit) => [unit.subject.id, unit]),
      );
      return cards.flatMap((card) => {
        const unit = byProduct.get(card.productId);
        return unit === undefined
          ? []
          : [
              {
                ...card,
                sponsored: true,
                // P101d · a Spotlight's call-tracking number; P101g · its creative.
                ad: cardTrackingOf(unit),
              },
            ];
      });
    } catch (error) {
      this.logger.warn(
        `no sponsored cards on this page: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  /**
   * Rank and arrange a whole pool, and cache it.
   *
   * The three PDD §7 rules run here and nowhere else: `rankMasonryCandidates`
   * applies the formula and the daily shuffle, `arrangeMasonry` applies the
   * featured interleave and the business-adjacency rule, and the result is
   * stored under the seed that produced it.
   *
   * A build that races another is harmless — two replicas rank the same pool
   * with the same seed and the same plan, so they compute the *same* sequence
   * and the second write is byte-identical. That is the property the pure
   * functions buy: no lock is needed because there is nothing to disagree
   * about.
   */
  private async buildOrder(
    key: { seed: string; region: string; anchorKey: string; categoryKey: string },
    request: MasonryRequest,
    rules: FeedRules,
    seed: string,
  ): Promise<OrderedCard[]> {
    const plan = await this.rules.planFor(key.region, rules);

    const candidates = await this.products.candidates({
      anchor: this.anchorFor(request.geo, rules),
      ...(request.categoryId === undefined
        ? {}
        : {
            categoryId: request.categoryId,
            categoryIds: await this.categorySubtree(request.categoryId),
          }),
      limit: rules.maxRankedItems,
    });

    const ranked = rankMasonryCandidates(candidates, plan, seed, request.now);
    const arranged = arrangeMasonry(ranked, { featuredRatio: rules.featuredRatio });

    const order: OrderedCard[] = arranged.map((card) => ({
      productId: card.productId,
      businessId: card.businessId,
      featured: card.featured,
      score: card.score,
    }));

    await this.orders.write(key, order, rules.orderCacheSeconds);
    return order;
  }

  /**
   * One page of ordered positions, as cards.
   *
   * Two batched reads — the rows and the images — then `HOME-2`'s two links.
   * A position whose product no longer qualifies, or whose image is no longer
   * approved, produces no card: see decision 4. The order of the survivors is
   * the order of the window, never the order the reads came back in.
   */
  private async hydrate(window: readonly OrderedCard[], region: string): Promise<MasonryCard[]> {
    if (window.length === 0) return [];

    const rows = await this.products.cards(window.map((card) => card.productId));
    const imageIds = [...rows.values()]
      .map((row) => row.imageId)
      .filter((id): id is string => id !== null);
    const images = await this.media.cardsFor(imageIds);

    const [scheme, baseUrl, venueKinds] = await Promise.all([
      this.config.get('notification.deep_link_scheme', scopeOf(region)),
      this.config.get('notification.web_base_url', scopeOf(region)),
      this.venueKindsFor(rows.values(), region),
    ]);

    const cards: MasonryCard[] = [];
    for (const position of window) {
      const row = rows.get(position.productId);
      if (row === undefined) continue;

      const image = row.imageId === null ? undefined : drawableUnasked(images.get(row.imageId));
      const rendered: MasonryImage | undefined =
        image === undefined ? undefined : toMasonryImage(image);
      // `HOME-1` is a grid of pictures. A row whose only image is pending
      // moderation, or marked sensitive (a tile has no room for a cover,
      // q633), has nothing to render, and an empty tile is worse than one
      // fewer card.
      if (rendered === undefined) continue;

      const share = buildDeepLinks(`/products/${row.productId}`, scheme, baseUrl);

      cards.push({
        productId: row.productId,
        productSlug: row.productSlug,
        name: row.name,
        priceMinor: row.priceMinor,
        currency: row.currency,
        stockStatus: row.stockStatus,
        businessId: row.businessId,
        businessName: row.businessName,
        businessSlug: row.businessSlug,
        image: rendered,
        share: { url: share.web, appUrl: share.app },
        visitUrl: visitUrlOf(row),
        featured: row.featured,
        sponsored: false,
        ...(venueKinds.has(row.businessId) ? { venueKind: venueKinds.get(row.businessId) } : {}),
      });
    }

    return cards;
  }

  /**
   * `HOME-3`'s menu, as `can()` answers it for this caller.
   *
   * Ungated actions are reported as allowed rather than omitted, so a client
   * renders the menu from one total map instead of hard-coding which entries
   * have a gate — the branch that goes stale the day one gains one.
   *
   * `canAll` never consumes, whatever it is asked; a screen must not spend an
   * allowance by rendering.
   */
  private async actionsFor(context: EntitlementContext): Promise<MasonryActions> {
    // TASK-127 (`HOME-3`): an action's quota key is peeked beside its own key,
    // in the same never-consuming `canAll`.
    const gated = [
      ...new Set([
        ...Object.values(PRODUCT_CARD_ACTION_FEATURE_KEYS),
        ...Object.values(PRODUCT_CARD_ACTION_QUOTA_KEYS),
      ]),
    ];
    const decisions = await this.entitlements.canAll(context, gated);

    const actions: Partial<Record<ProductCardAction, Decision>> = {};
    for (const action of PRODUCT_CARD_ACTIONS) {
      const key = PRODUCT_CARD_ACTION_FEATURE_KEYS[action];
      const quotaKey = PRODUCT_CARD_ACTION_QUOTA_KEYS[action];
      const own = key === undefined ? allow() : (decisions[key] ?? allow());
      actions[action] = productCardActionDecision(
        own,
        quotaKey === undefined ? undefined : decisions[quotaKey],
      );
    }
    return actions as MasonryActions;
  }

  /**
   * TASK-193 (PRD §12 q1302, q1304): the businesses on this page that can be
   * paid for a gift, so a card draws Gift this disabled with a sentence for the
   * rest instead of the checkout refusing with 409 `business_not_payable`.
   *
   * One read for the page — a set, like `actions`, never a question per card.
   * Absent (not an empty list) when it would mean nothing or when it cannot be
   * answered: Gift this hidden for this caller, the `gift_payable_shops` flag
   * off, no commerce in this composition root, or the read failing. A client
   * treats absent as "unknown" and draws Gift this as before, so the release
   * before this field parses the page whenever the flag is off (q1304).
   */
  private async payableBusinessesFor(
    items: readonly MasonryCard[],
    actions: MasonryActions,
    flagContext: FlagContext,
  ): Promise<string[] | undefined> {
    if (this.payouts === undefined || items.length === 0) return undefined;
    if (gateOutcome(actions.gift) === 'hide') return undefined;
    if (!(await this.flags.isOn('gift_payable_shops', flagContext))) return undefined;

    const ids = [...new Set(items.map((card) => card.businessId))];
    try {
      const payable = await this.payouts.payableOwners('business', ids);
      return ids.filter((id) => payable.has(id)).toSorted();
    } catch (error) {
      // The home page must not fail because the payout read did.
      this.logger.warn(
        `payable businesses unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  /**
   * Where the proximity term measures from, rounded — see decision 2.
   *
   * `null` when the request established no position at all. That is not "far
   * away": the pool is then unbounded geographically and the proximity term
   * contributes nothing, so a visitor the edge could not place still gets a
   * home page ranked on the other four terms.
   */
  private anchorFor(geo: MasonryRequest['geo'], rules: FeedRules): FeedAnchor | null {
    if (geo.latitude === undefined || geo.longitude === undefined) return null;

    return {
      latitude: round(geo.latitude, ANCHOR_PRECISION),
      longitude: round(geo.longitude, ANCHOR_PRECISION),
      radiusKm: rules.proximityRadiusKm,
    };
  }

  /** The cache-key form of the same anchor, so the two can never disagree. */
  private anchorKeyFor(geo: MasonryRequest['geo'], rules: FeedRules): string {
    const anchor = this.anchorFor(geo, rules);
    if (anchor === null) return 'none';
    return `${anchor.latitude},${anchor.longitude},${anchor.radiusKm}`;
  }
}

/*
 * ---------------------------------------------------------------------------
 * Pure helpers
 * ---------------------------------------------------------------------------
 */

/** The UTC date, as PDD §7's seed key spells it. */
export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

/** `ConfigStore` scope for a region, or the global chain when there is none. */
function scopeOf(region: string): ConfigContext {
  return region === MASONRY_GLOBAL_REGION ? {} : { region };
}

/**
 * Where in the ordering this cursor continues.
 *
 * The card the cursor names, plus one. Two things make it restart from the top
 * instead, and both are the same failure — the sequence is not the one the
 * cursor was issued against:
 *
 *  - **the product is gone from the ordering**, because it was rebuilt from a
 *    pool that no longer contains it;
 *  - **its score has changed**, which means the weights or the pool moved.
 *
 * Restarting is the honest answer: continuing from a *position* in a different
 * sequence would silently skip or repeat whatever moved across it. A reader
 * sees the top of the feed again, which is recoverable; a reader who never sees
 * forty cards has no way to know.
 */
export function positionAfter(
  order: readonly OrderedCard[],
  cursor: { lastScore: number; lastProductId: string } | null,
): number {
  if (cursor === null) return 0;

  const index = order.findIndex((card) => card.productId === cursor.lastProductId);
  if (index === -1) return 0;
  if (order[index]?.score !== cursor.lastScore) return 0;

  return index + 1;
}
