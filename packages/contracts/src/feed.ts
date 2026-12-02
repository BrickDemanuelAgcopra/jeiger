/**
 * The Pinterest-style product masonry home feed (`HOME-1`, `HOME-2`, `HOME-3`,
 * `HOME-4`, `HOME-7`; PDD §7; feature map §6, §40).
 *
 * PDD §7 is four numbered points and one formula, and three of them are
 * *rules* rather than shapes — the same reason `isProductUrlAllowed`,
 * `evaluateOpenState` and `featuredSlotMatches` live in this package:
 *
 *  - **{@link scoreMasonryCandidate}** — the formula. `apps/api` ranks with it,
 *    `/admin/feed/rules` previews with it, and a version living in only one of
 *    them would make the preview a lie the first time either changed.
 *  - **{@link arrangeMasonry}** — the featured interleave and the "never
 *    adjacent from the same business" rule. Pure and total, so the acceptance
 *    criteria are unit tests over an array rather than fixtures in a database.
 *  - **{@link shuffleRank}** — the per-region daily shuffle. Deterministic from
 *    `(seed, productId)` alone, which is what makes "same seed → same order"
 *    provable rather than observed.
 *
 * ## The five terms are normalised; the weights are what differ
 *
 * PDD §7 writes
 *
 * ```
 * score = w_featured·featured + w_fresh·recency + w_geo·proximity
 *       + w_quality·image_quality + w_engagement·(likes+wishlists+events)
 * ```
 *
 * and names no weights and no units. Four of the five terms have no natural
 * scale — an age in hours, a distance in kilometres, a pixel count and a raw
 * event count are not comparable, and weighting them as written would make
 * `w_engagement` do the work of all five on any product with more than a
 * handful of likes. So every term is mapped into `[0, 1]` first
 * ({@link masonryTerms}) and the weights are the only thing an administrator
 * tunes. That is a reading of the formula, not a change to it: the ordering it
 * produces for any given set of weights is the ordering the formula describes.
 *
 * ## What is deliberately *not* here
 *
 * **No default weights.** They are `feed.masonry_weights` in the config
 * catalogue, which ships `featured: 1` and the other four at zero — exactly
 * `HOME-1`'s "ordered featured → random across businesses" and nothing more.
 * Inventing numbers for the other four is what `CONFIG_KEYS_WITHOUT_DEFAULT`
 * refuses for `ranking.weights`, and this file would be the place it leaked in.
 *
 * **No candidate selection.** Which products are *eligible* — live, on a
 * published listing, with a photo, within range — is a query over tables this
 * package cannot see. `apps/api`'s `modules/business` answers it and hands the
 * signals here. Ranking is policy; retrieval is not.
 *
 * **No rating, and no sponsored label.** A card's stars are a `REV-1` aggregate
 * with its own display threshold, and `SRCH-5`'s sponsored slots are a search
 * concept: `featured` here is paid *placement* (`masonry.featured.buy`), which
 * `HOME-1` orders by and `masonry_featured_ratio` spaces.
 */

import { z } from 'zod';

import { AdTrackingSchema } from './ad-tracking.js';
import { CmsHomeSectionKindSchema } from './cms.js';
import { CursorSchema } from './pagination.js';
import { DecisionSchema } from './entitlement.js';
import { MediaVariantNameSchema } from './media.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';
import { productCardActionSchema } from './event.js';
import { VenueKindSchema } from './event-occasions.js';
import { StockStatusSchema } from './product.js';

/*
 * ---------------------------------------------------------------------------
 * The ranking plan — PDD §7 point 1
 * ---------------------------------------------------------------------------
 */

/**
 * The five weights, named for the terms PDD §7 names.
 *
 * `.strict()` and every field required: a partial weight map would mean a
 * missing term silently weighing zero, which is a ranking change nobody wrote
 * down. An administrator who wants a term off writes `0`.
 *
 * The ceiling is 100 rather than 1 so weights can be expressed as whole
 * numbers ("featured is worth three times freshness") without anybody having to
 * normalise them by hand; only the *ratios* between them affect the order.
 */
export const MasonryWeightsSchema = z
  .object({
    featured: z.number().min(0).max(100),
    freshness: z.number().min(0).max(100),
    proximity: z.number().min(0).max(100),
    imageQuality: z.number().min(0).max(100),
    engagement: z.number().min(0).max(100),
  })
  .strict();
export type MasonryWeights = z.infer<typeof MasonryWeightsSchema>;

/** The five term names, for iteration and for the admin console's form. */
export const MASONRY_WEIGHT_NAMES = [
  'featured',
  'freshness',
  'proximity',
  'imageQuality',
  'engagement',
] as const satisfies readonly (keyof MasonryWeights)[];

/**
 * Everything the scorer needs beyond the weights.
 *
 * The three scales live here rather than inside {@link MasonryWeights} because
 * they answer a different question: a weight says *how much* a term counts, and
 * a scale says *what counts as a full mark*. Changing `freshnessHalfLifeHours`
 * from a day to a week does not change how much freshness matters, only what
 * "fresh" means.
 */
export interface MasonryRankingPlan {
  readonly weights: MasonryWeights;
  /** Hours after which a product's freshness term has halved. */
  readonly freshnessHalfLifeHours: number;
  /** Distance at which the proximity term reaches zero. */
  readonly proximityRadiusKm: number;
  /**
   * The width, in pixels, of a full-quality card image.
   *
   * The top rung of `media.image_variants`. An image uploaded narrower than
   * that never produces it — the ladder clamps rather than upscales — so its
   * share of that width *is* its quality as a card. A measure the media module
   * already defines, rather than a threshold invented here.
   */
  readonly imageReferenceWidth: number;
}

/*
 * ---------------------------------------------------------------------------
 * Candidates and signals
 * ---------------------------------------------------------------------------
 */

/**
 * One eligible product, as the signals PDD §7 ranks on.
 *
 * Not a product: there is no name, no price and no image here, because none of
 * them affects the order. The card is assembled separately, from the ids that
 * survive, so a ranking pass over a thousand candidates carries a thousand
 * numbers rather than a thousand rendered cards.
 */
export interface MasonryCandidate {
  readonly productId: string;
  readonly businessId: string;
  /** `masonry.featured.buy` — paid placement, `HOME-1`'s first ordering key. */
  readonly featured: boolean;
  /** When the product was created. The freshness term's input. */
  readonly createdAt: Date;
  /**
   * Kilometres from the viewer's anchor, or `null` when the request resolved
   * no place at all.
   *
   * `null` is not "far away": it means the platform could not say, and a term
   * that cannot be answered contributes **nothing** rather than a penalty — the
   * same posture `EntitlementContext` takes for a dimension it cannot answer,
   * inverted because this is a ranking rather than a gate. A viewer with no
   * location gets a feed ranked on the other four terms, not an empty one.
   */
  readonly distanceKm: number | null;
  /**
   * The card image's width in pixels, or `null` for a product with none
   * rendered.
   *
   * The *source* width, which is the same signal as "the widest variant the
   * pipeline produced": the ladder never upscales, so the widest variant is
   * `min(source, topRung)`, and clamping either against `topRung` gives the
   * identical term. One column instead of an aggregation per candidate.
   */
  readonly imageWidth: number | null;
  /** `likes + wishlists + createEvents` — PDD §7's engagement sum. */
  readonly engagement: number;
}

/** The five normalised terms, before the weights are applied. */
export interface MasonryTerms {
  readonly featured: number;
  readonly freshness: number;
  readonly proximity: number;
  readonly imageQuality: number;
  readonly engagement: number;
}

/** What the whole pool tells one candidate's scoring. */
export interface MasonryScoringContext {
  /** The instant freshness is measured against. Passed in, never `Date.now()`. */
  readonly now: Date;
  /**
   * The busiest product in the pool, by the engagement sum.
   *
   * Engagement is scored **relative to the pool** rather than against a fixed
   * reference count, because no document states what "a lot of likes" is and a
   * reference that outgrew the platform would flatten the term to zero for
   * everybody. A share of the busiest product, on a log scale, needs no such
   * number and keeps the term in the same `[0, 1]` range as the other four.
   *
   * `0` when nothing in the pool has any engagement, which makes every
   * candidate's term `0` rather than a division by zero.
   */
  readonly maxEngagement: number;
}

/**
 * Scores are rounded to this many decimal places before anything compares them.
 *
 * Two reasons, and both are correctness rather than tidiness. Floating-point
 * addition is not associative, so two candidates that *should* tie can differ
 * by 1e-17 — and a tie is precisely where {@link shuffleRank} is supposed to
 * decide, so an invisible difference would silently disable the daily shuffle
 * for those two cards. And the cursor carries `lastScore` across the wire as
 * JSON, where it has to compare equal to a score recomputed later.
 */
const SCORE_PRECISION = 1e6;

/** Round to {@link SCORE_PRECISION}. Exported for the tests that pin the tie rule. */
export function roundMasonryScore(value: number): number {
  return Math.round(value * SCORE_PRECISION) / SCORE_PRECISION;
}

/**
 * The five terms of PDD §7's formula, each in `[0, 1]`.
 *
 * - **featured** — `1` or `0`. `HOME-1`'s first ordering key.
 * - **freshness** — exponential decay with a half-life, so a product is worth
 *   half as much after `freshnessHalfLifeHours` and never reaches zero. A
 *   linear "age over a window" would make everything older than the window
 *   indistinguishable, which is how a feed stops moving.
 * - **proximity** — linear from `1` at the viewer to `0` at the radius. Linear
 *   rather than decayed because a radius is a statement about a market area:
 *   past it, "further" stops meaning anything.
 * - **imageQuality** — the widest produced variant's width over the ladder's
 *   top rung. A product with no image scores `0`; the feed does not rank one
 *   in the first place, but a signal that threw on `null` would make that an
 *   assumption rather than a property.
 * - **engagement** — `log1p(sum) / log1p(poolMax)`. Logarithmic because the
 *   difference between 0 and 10 likes says much more about a product than the
 *   difference between 1,000 and 1,010.
 */
export function masonryTerms(
  candidate: MasonryCandidate,
  plan: MasonryRankingPlan,
  context: MasonryScoringContext,
): MasonryTerms {
  const ageHours = Math.max(
    0,
    (context.now.getTime() - candidate.createdAt.getTime()) / (60 * 60 * 1000),
  );

  const freshness =
    plan.freshnessHalfLifeHours > 0
      ? Math.exp((-Math.LN2 * ageHours) / plan.freshnessHalfLifeHours)
      : 0;

  const proximity =
    candidate.distanceKm === null || plan.proximityRadiusKm <= 0
      ? 0
      : Math.max(0, 1 - candidate.distanceKm / plan.proximityRadiusKm);

  const imageQuality =
    candidate.imageWidth === null || plan.imageReferenceWidth <= 0
      ? 0
      : Math.min(1, candidate.imageWidth / plan.imageReferenceWidth);

  const engagement =
    context.maxEngagement <= 0
      ? 0
      : Math.min(
          1,
          Math.log1p(Math.max(0, candidate.engagement)) / Math.log1p(context.maxEngagement),
        );

  return {
    featured: candidate.featured ? 1 : 0,
    freshness,
    proximity,
    imageQuality,
    engagement,
  };
}

/** PDD §7's weighted sum, rounded so ties are ties. */
export function scoreMasonryCandidate(
  candidate: MasonryCandidate,
  plan: MasonryRankingPlan,
  context: MasonryScoringContext,
): number {
  const terms = masonryTerms(candidate, plan, context);
  const { weights } = plan;

  return roundMasonryScore(
    weights.featured * terms.featured +
      weights.freshness * terms.freshness +
      weights.proximity * terms.proximity +
      weights.imageQuality * terms.imageQuality +
      weights.engagement * terms.engagement,
  );
}

/*
 * ---------------------------------------------------------------------------
 * The daily shuffle — PDD §7 point 1
 * ---------------------------------------------------------------------------
 */

/**
 * A stable pseudo-random rank in `[0, 1)` for one product under one seed.
 *
 * PDD §7: *"A per-region daily seed (`masonry_seed:{region}:{date}`) drives a
 * deterministic shuffle so pagination is stable for a user within a day."*
 * This is that shuffle. It is a **tie-break**, not a re-order: two products the
 * formula scores equally are separated by it, which is what turns `HOME-1`'s
 * "random across businesses" into an order that survives a page boundary.
 *
 * FNV-1a over `seed + ':' + productId`, then the top 32 bits scaled. Not a
 * cryptographic hash and it does not need to be — nothing is hidden by it, and
 * a product's position is public the moment the feed renders. What it does need
 * is to be *identical everywhere*, which a named 32-bit algorithm is and
 * `Math.random()` seeded by hand is not.
 *
 * The separator matters: without it, seed `ab` with id `c` and seed `a` with id
 * `bc` would hash the same, so two consecutive days could produce the identical
 * feed by coincidence. A colon is safe as one because a seed is hexadecimal and
 * a product id is a uuid — neither can contain it.
 */
export function shuffleRank(seed: string, productId: string): number {
  const input = `${seed}:${productId}`;
  let hash = 0x81_1c_9d_c5;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index) & 0xff;
    // The FNV-1a 32-bit prime, as the shifts that survive JavaScript's 32-bit
    // bitwise semantics: `hash * 16777619` loses precision above 2^53.
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0;
  }

  return hash / 0x1_00_00_00_00;
}

/** A candidate with its score and its shuffle rank, ready to arrange. */
export interface ScoredMasonryCandidate extends MasonryCandidate {
  readonly score: number;
  readonly shuffle: number;
}

/**
 * Score every candidate and put them in ranked order.
 *
 * The order is `score` descending, then {@link shuffleRank} ascending, then
 * `productId` ascending. All three are needed: the score is the formula, the
 * shuffle is PDD §7's daily randomisation *within* a score, and the id is the
 * last resort so that two products which somehow collide on both still have one
 * defined order rather than whichever the sort happened to visit first.
 *
 * `maxEngagement` is computed here, over the pool as given, so the caller
 * cannot forget it and two pages of the same pool cannot normalise differently.
 */
export function rankMasonryCandidates(
  candidates: readonly MasonryCandidate[],
  plan: MasonryRankingPlan,
  seed: string,
  now: Date,
): ScoredMasonryCandidate[] {
  const maxEngagement = candidates.reduce(
    (highest, candidate) => Math.max(highest, candidate.engagement),
    0,
  );
  const context: MasonryScoringContext = { now, maxEngagement };

  return candidates
    .map((candidate) => ({
      ...candidate,
      score: scoreMasonryCandidate(candidate, plan, context),
      shuffle: shuffleRank(seed, candidate.productId),
    }))
    .toSorted(
      (left, right) =>
        right.score - left.score ||
        left.shuffle - right.shuffle ||
        (left.productId < right.productId ? -1 : left.productId > right.productId ? 1 : 0),
    );
}

/*
 * ---------------------------------------------------------------------------
 * The arrangement — PDD §7 point 2
 * ---------------------------------------------------------------------------
 */

/** The one thing that arranges a ranked pool. `1` means every card may be featured. */
export interface MasonryArrangementRules {
  /** `masonry_featured_ratio`: the denominator N of "1 featured in N cards". */
  readonly featuredRatio: number;
}

/** What an arrangement needs of an item. Anything ranked satisfies it. */
export interface ArrangeableCard {
  readonly productId: string;
  readonly businessId: string;
  readonly featured: boolean;
}

/**
 * Space the featured cards and separate same-business neighbours, in rank order.
 *
 * PDD §7 point 2: *"Featured products are interleaved at the admin-configured
 * `masonry_featured_ratio` (e.g., 1 in 6), never adjacent from the same
 * business."*
 *
 * ## The ratio is a ceiling, not a quota
 *
 * Point 1 puts `featured` in the score and point 2 spaces featured cards 1-in-N,
 * which only reconcile one way: any `w_featured` large enough to mean anything
 * puts every featured card at the top of the ranked pool, and the ratio is what
 * stops the first forty cards all being paid placements. So this walks the
 * ranked order and *defers* a featured card that would land too close to the
 * last one — it never promotes one, and it never invents a slot for one. A feed
 * with no featured products at all is simply a feed with no featured products.
 *
 * ## Two spacing rules, and the business one wins
 *
 * At each position it takes the highest-ranked remaining card that breaks
 * neither rule. When none qualifies it relaxes the **featured** rule first,
 * because "never adjacent from the same business" is the absolute PDD §7 writes
 * and the interleave is a rate. When even that leaves nothing — the tail is all
 * one business's catalogue — it takes the highest-ranked card regardless, since
 * emitting a same-business pair is better than dropping cards a reader has
 * already scrolled to.
 *
 * ## It is a permutation, which is what makes the cursor work
 *
 * Every input appears exactly once in the output. The feed caches the arranged
 * order whole and pages by position, so both rules hold **across page
 * boundaries** — an arrangement computed per page could not know what the last
 * card of the previous page was, and 1-in-6 would become 1-in-6-per-page.
 */
export function arrangeMasonry<T extends ArrangeableCard>(
  ranked: readonly T[],
  rules: MasonryArrangementRules,
): T[] {
  const ratio = Math.max(1, Math.floor(rules.featuredRatio));
  const used: boolean[] = Array.from({ length: ranked.length }, () => false);
  const output: T[] = [];

  let firstUnused = 0;
  let previousBusinessId: string | null = null;
  /** Index in `output` of the last featured card, or `-Infinity` for none yet. */
  let lastFeaturedAt = Number.NEGATIVE_INFINITY;

  const take = (index: number): void => {
    const card = ranked[index];
    if (card === undefined) return;
    used[index] = true;
    output.push(card);
    previousBusinessId = card.businessId;
    if (card.featured) lastFeaturedAt = output.length - 1;
  };

  /** The first unused card at or after `firstUnused` that `accepts`. */
  const findFirst = (accepts: (card: T) => boolean): number => {
    for (let index = firstUnused; index < ranked.length; index += 1) {
      if (used[index] === true) continue;
      const card = ranked[index];
      if (card !== undefined && accepts(card)) return index;
    }
    return -1;
  };

  while (output.length < ranked.length) {
    const position = output.length;
    // A featured card may sit here only if the previous one is at least
    // `ratio` positions back — that is what "1 in N" means as a ceiling.
    const featuredAllowed = position - lastFeaturedAt >= ratio;
    const businessOk = (card: T): boolean => card.businessId !== previousBusinessId;

    // Both rules, then the featured rule relaxed, then neither. The order of
    // the fallbacks is the whole policy; see the header.
    let chosen = findFirst((card) => businessOk(card) && (featuredAllowed || !card.featured));
    if (chosen === -1) chosen = findFirst(businessOk);
    if (chosen === -1) chosen = findFirst(() => true);
    if (chosen === -1) break;

    take(chosen);
    while (firstUnused < ranked.length && used[firstUnused] === true) firstUnused += 1;
  }

  return output;
}

/*
 * ---------------------------------------------------------------------------
 * The seed and the cursor — PDD §7 points 1 and 3
 * ---------------------------------------------------------------------------
 */

/** The `region` component when a request resolved no country at all. */
export const MASONRY_GLOBAL_REGION = 'global';

/**
 * `masonry_seed:{region}:{date}` — PDD §7 point 1, spelled as PDD spells it.
 *
 * Built here rather than in `apps/api` for the reason every other key builder
 * in this package is: the admin console showing an operator which seed a region
 * is on and the API reading it have to agree on the string, and a key template
 * duplicated across a boundary is one that drifts on the day somebody adds a
 * prefix.
 *
 * `date` is a UTC `YYYY-MM-DD`. Not the viewer's local date: two viewers in one
 * region either see the same ordering or the phrase "per-region daily seed"
 * means nothing, and a per-timezone seed would give the same region two feeds
 * for several hours a day.
 */
export function masonrySeedKey(region: string, date: string): string {
  return `masonry_seed:${region}:${date}`;
}

/**
 * PDD §7 point 3: `cursor = base64(seed, lastScore, lastProductId)`.
 *
 * All three are load-bearing.
 *
 * - **`seed`** pins the cursor to the ordering that issued it, so a reader who
 *   started before midnight keeps reading that ordering rather than being
 *   shuffled mid-scroll.
 * - **`lastProductId`** is the position — the feed finds it in the arranged
 *   order and continues after it.
 * - **`lastScore`** is the check. If the card at that position no longer scores
 *   what the cursor says, the ordering moved underneath and the feed restarts
 *   rather than serving a page from a different arrangement.
 *
 * The payload is opaque to clients (`pagination.ts`), and a tampered cursor
 * fails `decodeCursor` and reads as "start from the beginning" — never as a
 * query fragment.
 */
export const MasonryCursorSchema = z
  .object({
    seed: z.string().min(1).max(64),
    lastScore: z.number(),
    lastProductId: IdSchema,
  })
  .strict();
export type MasonryCursor = z.infer<typeof MasonryCursorSchema>;

/*
 * ---------------------------------------------------------------------------
 * The card — `HOME-2`, `HOME-3`
 * ---------------------------------------------------------------------------
 */

/**
 * One rung of the card's image, with somewhere to fetch it.
 *
 * A slimmed `MediaVariantLink`: a masonry card needs a URL and the two
 * dimensions that let a client pick a rung and reserve the space before the
 * bytes arrive. It does **not** need the object key, the byte size or the
 * content type, and a public feed is the last place to send a storage key that
 * nothing renders.
 */
export const MasonryImageVariantSchema = z
  .object({
    name: MediaVariantNameSchema,
    url: z.url(),
    width: z.int().positive(),
    height: z.int().positive(),
  })
  .strict();
export type MasonryImageVariant = z.infer<typeof MasonryImageVariantSchema>;

/**
 * The card's picture (`HOME-2`, "product image").
 *
 * `aspect` is height ÷ width and is the whole reason the grid is a masonry: a
 * client reserves the tile's height from it before any byte of the image has
 * arrived, so the columns do not reflow as the feed loads. It is the same field
 * `feedProductSchema` in `./event.js` already gives the rendering components.
 */
export const MasonryImageSchema = z
  .object({
    mediaId: IdSchema,
    aspect: z.number().positive(),
    /** Ascending by width. Empty is impossible — a product with no rendered image is not ranked. */
    variants: z.array(MasonryImageVariantSchema).min(1),
  })
  .strict();
export type MasonryImage = z.infer<typeof MasonryImageSchema>;

/**
 * `HOME-2`'s Share, on both surfaces.
 *
 * Two URLs rather than one, for the reason `buildDeepLinks` exists: a share
 * sheet on a phone should hand over the link that opens the app, and a link
 * pasted into a browser has to work. Built server-side because the origins are
 * `config` rows a white-label brand overrides (`MON-4`), and a client that
 * assembled its own would hard-code one deployment's domain.
 */
export const MasonryShareSchema = z
  .object({
    url: z.url(),
    appUrl: z.string().min(1),
  })
  .strict();
export type MasonryShare = z.infer<typeof MasonryShareSchema>;

/**
 * One masonry card — `HOME-2`'s three fields and two icons.
 *
 * > "Card shows product image, business name, price; icons **Share** and
 * > **Visit Site**"
 *
 * Everything else on it is what a client needs to *act*: the ids the card
 * actions post to, the slugs a link is built from, and `featured` so a surface
 * can label paid placement. There is deliberately no score — the ranking is the
 * platform's, the cursor carries what pagination needs, and publishing a
 * per-card score would hand every competitor the weight of paid placement.
 *
 * Distinct from `feedProductSchema` in `./event.js`, which is what
 * `packages/ui` and `packages/ui-native` render from and stays the smaller
 * presentational shape.
 */
export const MasonryCardSchema = z
  .object({
    productId: IdSchema,
    productSlug: z.string(),
    name: z.string(),
    /** Integer minor units; `null` for a product with no price set. */
    priceMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema,
    stockStatus: StockStatusSchema,
    businessId: IdSchema,
    businessName: z.string(),
    businessSlug: z.string(),
    image: MasonryImageSchema,
    share: MasonryShareSchema,
    /** `HOME-2`'s Visit Site: the product's moderated URL, or the listing's. */
    visitUrl: z.url().nullable(),
    /** Paid placement (`masonry.featured.buy`), so a surface can label it. */
    featured: z.boolean(),
    /**
     * P79 · `ADS-1`/`ADS-2`: a unit the ads module placed on this page — an
     * auction winner or a Featured-masonry promotion — which a surface must
     * label "Sponsored". Distinct from `featured`, which is `HOME-1`'s plan
     * placement and is ordered, not sold per impression.
     */
    sponsored: z.boolean(),
    /** The unit's click tracking; present exactly when `sponsored`. */
    ad: AdTrackingSchema.optional(),
    /**
     * TASK-251 (PRD §12 q1479): the business is a venue — `hospitality` offers
     * Host a Party, `sport` also Get a Friendly Game Going
     * (`occasionsForVenue`). Absent for every other business.
     */
    venueKind: VenueKindSchema.optional(),
  })
  .strict();
export type MasonryCard = z.infer<typeof MasonryCardSchema>;

/**
 * Which of `HOME-3`'s actions this caller may perform, from `can()`.
 *
 * Resolved once per page rather than once per card: every gate in
 * `PRODUCT_CARD_ACTION_FEATURE_KEYS` is a property of the *caller*, not of the
 * product, so a per-card copy would be twenty identical decisions on the wire
 * and twenty chances for them to disagree.
 *
 * Ungated actions (`open`, `share`, `visit`, `like`, `wishlist`, `rate`) are
 * present and always allowed, so a client renders the menu from one map instead
 * of hard-coding which entries have a gate — which is the branch that goes
 * stale the day one gains one.
 */
export const MasonryActionsSchema = z.record(productCardActionSchema, DecisionSchema);
export type MasonryActions = z.infer<typeof MasonryActionsSchema>;

/*
 * ---------------------------------------------------------------------------
 * Layout and editorial — `HOME-7`, feature map §6
 * ---------------------------------------------------------------------------
 */

/**
 * The column ladder (`HOME-7` "breakpoints", feature map §6 "column/breakpoint
 * config").
 *
 * The four Tailwind breakpoints `packages/ui`'s `MasonryGrid` already takes as
 * a prop, plus the minimum column width the imported design system prefers.
 * `colMinPx` is the default mechanism — the browser fits as many columns as it
 * allows, so the feed reflows continuously — and the ladder overrides it when
 * an operator wants fixed counts. Both are served so the client does not have
 * to know which one the administrator chose.
 *
 * This is the shape PRD §12 question 11 was waiting for: P04b shipped the
 * values as design tokens and recorded that no config key existed yet.
 */
export const MasonryColumnLadderSchema = z
  .object({
    sm: z.int().min(1).max(12),
    md: z.int().min(1).max(12),
    lg: z.int().min(1).max(12),
    xl: z.int().min(1).max(12),
    /** Minimum column width in pixels; the reflow mechanism. */
    colMinPx: z.int().min(80).max(1_000),
    /** Gutter, in pixels. */
    gapPx: z.int().min(0).max(200),
  })
  .strict();
export type MasonryColumnLadder = z.infer<typeof MasonryColumnLadderSchema>;

/**
 * One card inside a band — a featured business, a city guide, a testimonial.
 * Written by the editor (PRD §12 q729): the CMS fetches nothing for it.
 */
export const FeedSectionItemSchema = z
  .object({
    title: z.string().max(200),
    subtitle: z.string().max(500).nullable(),
    imageUrl: z.url().nullable(),
    /** A path on this platform, never an absolute URL — `DeepLinkTemplateSchema`'s rule. */
    href: z.string().max(500).nullable(),
  })
  .strict();
export type FeedSectionItem = z.infer<typeof FeedSectionItemSchema>;

/**
 * A CMS-managed band above or between the cards (feature map §6, "CMS hero &
 * sections"; §35 "Homepage hero, headings, sections").
 *
 * P23 shipped the envelope empty and shapeless "because the alternative is a
 * second request the client makes only once the CMS exists"; **P90 fills it**:
 * `modules/cms` registers a provider into `apps/api`'s `FeedSectionRegistry`,
 * and a band gained a `kind` — §35's vocabulary, which tells a surface how to
 * draw it — and its `items`. The title, subtitle, image and link stay the
 * band's own heading, so a surface that draws only those still draws
 * something honest.
 */
export const FeedSectionSchema = z
  .object({
    key: z.string().min(1).max(64),
    kind: CmsHomeSectionKindSchema,
    title: z.string().max(200),
    subtitle: z.string().max(500).nullable(),
    imageUrl: z.url().nullable(),
    /** A path on this platform, never an absolute URL — `DeepLinkTemplateSchema`'s rule. */
    href: z.string().max(500).nullable(),
    /** Where it goes: `0` is above the grid, `n` is after the nth card. */
    afterPosition: z.int().nonnegative(),
    items: z.array(FeedSectionItemSchema).max(24),
  })
  .strict();
export type FeedSection = z.infer<typeof FeedSectionSchema>;

/*
 * ---------------------------------------------------------------------------
 * The page
 * ---------------------------------------------------------------------------
 */

/**
 * `GET /feed/masonry` — one screenful of `HOME-1`.
 *
 * The layout, the action availability and the editorial bands travel with the
 * cards rather than in three more round trips, because a home page that needs
 * four requests before it can render anything is a home page with a blank first
 * paint. `columns` and `sections` repeat on every page and that is accepted:
 * they are small, and a client that cached them would have no way to learn an
 * administrator had changed them.
 */
export const MasonryPageSchema = z
  .object({
    items: z.array(MasonryCardSchema),
    nextCursor: CursorSchema.nullable(),
    hasMore: z.boolean(),
    columns: MasonryColumnLadderSchema,
    actions: MasonryActionsSchema,
    sections: z.array(FeedSectionSchema),
    /** The region whose seed ordered this page — `HOME-6`'s dimension, and a debugging aid. */
    region: z.string().min(1).max(32),
    /**
     * TASK-193 (PRD §12 q1302, q1304): which of this page's businesses can be
     * paid for a gift. A card whose business is not in it draws Gift this
     * disabled with a sentence. **Absent means unknown**, never "none": the API
     * omits it while `gift_payable_shops` is off, while Gift this is hidden,
     * or when the read failed, and a client then draws Gift this as before.
     * Optional so this schema parses the release before it, and the flag keeps
     * the API from sending it to a client from before this field.
     */
    payableBusinessIds: z.array(IdSchema).max(1_000).optional(),
  })
  .strict();
export type MasonryPage = z.infer<typeof MasonryPageSchema>;

/**
 * Whether a card's Gift this can be paid for: `true` when the page did not say
 * (absent = unknown, see `payableBusinessIds`), else whether the card's
 * business is in the set.
 */
export function giftPayable(
  page: Pick<MasonryPage, 'payableBusinessIds'>,
  businessId: string,
): boolean {
  return page.payableBusinessIds === undefined || page.payableBusinessIds.includes(businessId);
}

/**
 * The businesses on a page whose cards draw Gift this disabled (q1302): those
 * the page answered for and left out. Empty when the page did not answer.
 */
export function unpayableBusinessIds(
  page: Pick<MasonryPage, 'items' | 'payableBusinessIds'>,
): string[] {
  return [
    ...new Set(page.items.map((card) => card.businessId).filter((id) => !giftPayable(page, id))),
  ];
}

/*
 * ---------------------------------------------------------------------------
 * `/admin/feed/rules` — `HOME-7`
 * ---------------------------------------------------------------------------
 */

/**
 * Every number behind the feed, as one console screen (`HOME-7`).
 *
 * > "Feed rules (featured weight, randomization seed, freshness, geo,
 * > breakpoints) are admin-configurable"
 *
 * One shape rather than nine `/admin/config` calls whose keys the screen would
 * have to know — the arrangement `SearchSettingsResponse` already uses, and for
 * the same reason. Each field is still a catalogued `config` key underneath, so
 * every write is validated against the catalogue and audited by `ConfigStore`.
 */
export const FeedRulesSchema = z
  .object({
    weights: MasonryWeightsSchema,
    /** `masonry_featured_ratio` — PDD §21's "1 in N", as N. */
    featuredRatio: z.int().positive(),
    freshnessHalfLifeHours: z.int().positive(),
    proximityRadiusKm: z.number().positive(),
    /** How often the per-region shuffle seed rotates. PDD §7 says daily. */
    seedRotationHours: z.int().min(1).max(8_760),
    columns: MasonryColumnLadderSchema,
    pageSize: z.int().min(1),
    maxRankedItems: z.int().min(1),
    orderCacheSeconds: z.int().min(1),
  })
  .strict();
export type FeedRules = z.infer<typeof FeedRulesSchema>;

/** A `PUT` names only what it changes; every field is optional, none is nullable. */
export const FeedRulesWriteSchema = FeedRulesSchema.partial().strict();
export type FeedRulesWrite = z.infer<typeof FeedRulesWriteSchema>;

/**
 * One row of the console's **Featured Products** list (feature map §40,
 * *Home Feed ├ Masonry Rules ├ Featured Products*).
 *
 * A read, and only a read. Featuring a product is
 * `PUT /businesses/:id/products/:id/featured`, which checks the owning
 * business's `masonry.featured.buy` limit — an administrator flipping the flag
 * from here would be paid placement with nothing paid, which is the argument
 * `ProductWriteSchema` already records for leaving `featured` out of it.
 */
export const FeaturedProductRowSchema = z
  .object({
    productId: IdSchema,
    name: z.string(),
    businessId: IdSchema,
    businessName: z.string(),
    priceMinor: MinorUnitsSchema.nullable(),
    currency: CurrencyCodeSchema,
    status: z.string(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type FeaturedProductRow = z.infer<typeof FeaturedProductRowSchema>;

/*
 * ---------------------------------------------------------------------------
 * Card actions (`HOME-6`, feature map §40 *Home Feed ├ Card Actions*)
 * ---------------------------------------------------------------------------
 */

/**
 * The seven counters `product_stats` holds, summed.
 *
 * `HOME-2`'s card offers seven actions and `HOME-6` asks for their counts; the
 * per-product numbers are `ProductStats` in `product.ts`, rolled up by a
 * debounced job. This is the same seven summed across the catalogue, which is
 * the only shape a platform-level console can show — "how much is the masonry
 * being used, and for what".
 *
 * **`gifts` is structurally always zero until P76.** `POST /products/:id/
 * actions` refuses `gift` by name rather than logging it, because a counter for
 * a gift nobody can pay for is a number that means nothing. The field is
 * carried rather than omitted so the screen can say that, instead of leaving an
 * operator wondering where gifting went.
 */
export const CardActionTotalsSchema = z
  .object({
    likes: z.int().min(0),
    wishlists: z.int().min(0),
    rates: z.int().min(0),
    gifts: z.int().min(0),
    createEvents: z.int().min(0),
    shares: z.int().min(0),
    visits: z.int().min(0),
    /** Products with a `product_stats` row — the roll-up job has run for them. */
    products: z.int().min(0),
  })
  .strict();
export type CardActionTotals = z.infer<typeof CardActionTotalsSchema>;

/** The sortable columns of the leaderboard, which are the counters themselves. */
export const CARD_ACTION_COLUMNS = [
  'likes',
  'wishlists',
  'rates',
  'gifts',
  'createEvents',
  'shares',
  'visits',
] as const;
export const CardActionColumnSchema = z.enum(CARD_ACTION_COLUMNS);
export type CardActionColumn = z.infer<typeof CardActionColumnSchema>;

/**
 * One product on the card-action leaderboard.
 *
 * The owning business travels with it because the question this screen answers
 * is "whose cards are people using", and resolving a name per row from the
 * console would be one listing lookup per row across a module boundary.
 */
export const CardActionProductSchema = z
  .object({
    productId: IdSchema,
    name: z.string(),
    businessId: IdSchema,
    businessName: z.string(),
    status: z.string(),
    featured: z.boolean(),
    likes: z.int().min(0),
    wishlists: z.int().min(0),
    rates: z.int().min(0),
    gifts: z.int().min(0),
    createEvents: z.int().min(0),
    shares: z.int().min(0),
    visits: z.int().min(0),
    /** Null until the debounced roll-up has run for this product. */
    lastAggregatedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type CardActionProduct = z.infer<typeof CardActionProductSchema>;

/** What `GET /admin/feed/card-actions` answers. */
export const CardActionReportSchema = z
  .object({
    totals: CardActionTotalsSchema,
    sortedBy: CardActionColumnSchema,
    items: z.array(CardActionProductSchema),
  })
  .strict();
export type CardActionReport = z.infer<typeof CardActionReportSchema>;
