/**
 * The three questions `modules/feed` asks `modules/business` (PDD §7, `HOME-1`,
 * feature map §40).
 *
 * CLAUDE.md: a module never reads another module's tables. The masonry ranks
 * products, on listings, with counters — three tables this module owns — so the
 * feed asks, and this is the shape of the asking. The `MEDIA_LOOKUP` /
 * `CONTENT_QUICK_ACTIONS` arrangement: a token, an interface, and
 * `useExisting`, so the consumer sees two methods rather than a store.
 *
 * ## Retrieval here, ranking there — and the line is deliberate
 *
 * {@link ProductFeedPort.candidates} returns *signals*, never a score and never
 * an order the feed must trust. PDD §7's formula, its weights, the daily
 * shuffle and the featured interleave are all policy, they all live in
 * `modules/feed`, and they are all pure functions there — which is what lets
 * "same seed → same order" be a unit test rather than a database fixture.
 *
 * What this side decides is which products are *eligible* and which of them
 * enter the pool at all, because both are questions about rows:
 *
 *  - **Eligible** is `products.status = 'active'`, on a `published` listing,
 *    with at least one image. The image is not fussiness — `HOME-1` is a grid
 *    of pictures, and `toProductSummary` in `product.presenter.ts` already
 *    records that a product with no photo "is simply not eligible for the
 *    masonry, which P23 filters on". The listing check is the same one
 *    `ProductStore.search` and `ProductSearchContributor` apply, for the same
 *    reason: a live product on a suspended listing would be a Trust & Safety
 *    action the home page quietly undid.
 *  - **In the pool** is the newest `limit` of those, featured first. A pool has
 *    to be bounded — the feed ranks it in memory and caches the result — and
 *    "newest" is the one ordering that needs no weights to compute, so
 *    candidate generation cannot smuggle a ranking decision into retrieval.
 *
 * The consequence is stated rather than hidden: an old product with enormous
 * engagement does not enter a pool that is already full of newer ones, whatever
 * `w_engagement` says. On a catalogue smaller than `feed.max_ranked_items` —
 * every region for a long time — the pool is everything and the question does
 * not arise. PRD §12 question 80.
 *
 * ## Distance is computed here because the geometry is here
 *
 * `businesses.geom` is a PostGIS `Point` that CLAUDE.md and `BusinessRow` both
 * say is never read through the ORM. The caller supplies an anchor and this
 * side answers in kilometres, which keeps `ST_DWithin` and `ST_Distance` in the
 * module that owns the column and keeps the feed free of SQL it cannot see the
 * tables for.
 */

import type {
  CardActionColumn,
  CardActionProduct,
  CardActionTotals,
  StockStatus,
} from '@jeiger/contracts';

export const PRODUCT_FEED = Symbol.for('jeiger:products:feed');

/** Where the viewer is, for the radius filter and the proximity term. */
export interface FeedAnchor {
  readonly latitude: number;
  readonly longitude: number;
  /** Products further than this from the anchor do not enter the pool at all. */
  readonly radiusKm: number;
}

export interface FeedCandidateQuery {
  /**
   * The viewer's place, or `null` when the request resolved none.
   *
   * `null` means no geographic filter — the pool is the newest eligible
   * products platform-wide. Not an empty result: a visitor whose country the
   * edge could not establish still gets a home page.
   */
  readonly anchor: FeedAnchor | null;
  /** Narrow to one `TAX-1` category, for a filtered feed. */
  readonly categoryId?: string | undefined;
  /**
   * The filtered category **and every category below it** (TASK-249, `HOME-1`,
   * `TAX-1`): the home page's "Venues & Spaces" must show a function room
   * filed under "Function rooms". The taxonomy owns the tree, so the feed
   * resolves it and hands the ids here; when absent, `categoryId` alone.
   */
  readonly categoryIds?: readonly string[] | undefined;
  /** `feed.max_ranked_items`. */
  readonly limit: number;
}

/**
 * One eligible product's ranking signals.
 *
 * Deliberately the same field names as `MasonryCandidate` in
 * `@jeiger/contracts`, minus nothing and plus nothing: this is what that type
 * is fed with, and a mapping layer between two identical shapes is a place for
 * them to drift.
 */
export interface FeedCandidateRow {
  readonly productId: string;
  readonly businessId: string;
  readonly featured: boolean;
  readonly createdAt: Date;
  /** Kilometres from the anchor, or `null` when the query had none. */
  readonly distanceKm: number | null;
  /** Width of the widest variant of the card image, or `null` if it has none rendered. */
  readonly imageWidth: number | null;
  /** `likes + wishlists + createEvents` — PDD §7's engagement sum. */
  readonly engagement: number;
}

/**
 * Everything a masonry card renders, except the image and the links.
 *
 * The image is `MEDIA_CARDS`' answer and the share and visit URLs are built
 * from `config` origins, both in `modules/feed`. What comes from here is the
 * row: `HOME-2`'s three fields, the slugs a link is built from, and the ids the
 * card's actions post to.
 */
export interface FeedCardRow {
  readonly productId: string;
  readonly productSlug: string;
  readonly name: string;
  readonly priceMinor: number | null;
  readonly currency: string;
  readonly stockStatus: StockStatus;
  readonly featured: boolean;
  /** The product's own moderated Visit Site target, or `null`. */
  readonly productUrl: string | null;
  readonly businessId: string;
  readonly businessName: string;
  readonly businessSlug: string;
  /** `HOME-2`'s Visit Site falls back to the listing's website. */
  readonly businessWebsite: string | null;
  /** First entry of `products.images`; `null` for a product with none. */
  readonly imageId: string | null;
}

/** What the §40 *Featured Products* console narrows by. */
export interface FeaturedProductQuery {
  readonly businessId?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

/** One row of that console. */
export interface FeaturedProductRow {
  readonly productId: string;
  readonly name: string;
  readonly businessId: string;
  readonly businessName: string;
  readonly priceMinor: number | null;
  readonly currency: string;
  readonly status: string;
  readonly createdAt: Date;
}

/**
 * What the §40 *Card Actions* console narrows by (`HOME-6`).
 *
 * No status filter and no business filter: the screen's question is
 * platform-wide ("how much is the masonry being used, and for what"), and a
 * filtered total would be a number an operator could mistake for the whole.
 * The only choice is which counter orders the leaderboard.
 */
export interface CardActionQuery {
  /** Which of the seven counters the leaderboard is ordered by. */
  readonly sortBy: CardActionColumn;
  readonly limit: number;
}

export interface ProductFeedPort {
  /**
   * The pool: eligible products with their ranking signals, newest first.
   *
   * Ordered `featured DESC, created_at DESC, id DESC` — a *retrieval* order,
   * not a ranking. The feed re-orders everything it is given; this order only
   * decides which rows make the cut when the catalogue is larger than `limit`.
   */
  candidates(query: FeedCandidateQuery): Promise<FeedCandidateRow[]>;

  /**
   * The categories at least one eligible product is filed under (TASK-273 ·
   * `HOME-1`, `TAX-1`): the pool's own filter with no anchor and no category,
   * reduced to distinct `category_id`s.
   *
   * The product tree mirrors Yelp's list (over a thousand kinds), so the home
   * page, its chips and the header draw only the kinds that have something in
   * them; a section per kind of a large root would otherwise be a feed read per
   * kind. No anchor: the answer is the same for everybody, so it can be cached,
   * and a kind whose products are all elsewhere is one empty section the page
   * already drops.
   */
  categoriesInUse(): Promise<string[]>;

  /**
   * The card rows for one page of ids.
   *
   * A `Map`, for the reason `findManyByIds` returns one: a product that went
   * archived between the ordering being cached and this page being served is
   * absent, and the feed drops that card rather than shifting every card after
   * it. It re-applies the eligibility filter for the same reason — a cached
   * ordering is a snapshot, and serving a suspended listing's product from one
   * would be the Trust & Safety hole the pool query exists to close.
   */
  cards(productIds: readonly string[]): Promise<Map<string, FeedCardRow>>;

  /**
   * Everything currently holding paid placement — feature map §40's
   * *Home Feed ├ Featured Products*.
   *
   * A read, and only a read. Featuring a product is
   * `PUT /businesses/:id/products/:id/featured`, which checks the owning
   * business's `masonry.featured.buy` limit; an administrator flipping the
   * column from the feed console would be the placement with nothing paid,
   * which is the argument `ProductWriteSchema` already records for leaving
   * `featured` out of it.
   *
   * Here rather than through `ProductService.list` because §40 files this
   * screen under *Home Feed*, and because the console shows the owning
   * business's name beside every row — which through the product service would
   * be a listing lookup per row, across a module boundary, for a page.
   *
   * **No status filter, and none is needed.** P20's
   * `products_featured_check` — `CHECK (NOT featured OR status = 'active')` —
   * already makes `featured` imply `active`, so paid placement can never point
   * at a 404 and this query cannot return one. The `status` column travels
   * anyway, so that a row which somehow escaped the constraint appears on the
   * screen rather than being filtered out of it. ADR-027 §1, ADR-030.
   */
  featured(query: FeaturedProductQuery): Promise<{ items: FeaturedProductRow[]; total: number }>;

  /**
   * `HOME-6`'s seven counters — summed, and the products that carry the most —
   * for feature map §40's *Home Feed ├ Card Actions*.
   *
   * Here rather than in `modules/feed` because `product_stats` is this module's
   * table, and here rather than through `ProductService.statsFor` because that
   * answers one product at a time: a console that called it per row would be a
   * query per card for a screen that is entirely about the aggregate.
   *
   * **The totals are over every product with a `product_stats` row**, whatever
   * its status. A like on a product that has since been archived still
   * happened, and a total that quietly excluded it would not reconcile with
   * `feed_impressions` or with anything else. The leaderboard carries each
   * row's `status` so the screen can say which of its entries are no longer
   * live.
   *
   * `lastAggregatedAt` travels for the same reason `FeaturedProductRow.status`
   * does: the counters are a debounced roll-up, so "zero" and "the job has not
   * run yet" are different facts and only one of them is about the product.
   */
  cardActions(
    query: CardActionQuery,
  ): Promise<{ totals: CardActionTotals; items: CardActionProduct[] }>;
}
