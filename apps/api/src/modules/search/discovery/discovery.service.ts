/**
 * `SRCH-4`'s discovery shelves — the query path (feature map §5 row 6; PDD §11;
 * ADR-094).
 *
 * `SearchService`'s sibling and deliberately its shape: resolve the config, the
 * ranking and the viewer once, build a pure body per shelf, run it, present the
 * hits with the presenter every search uses. What it does **not** share is a
 * cursor, and that is the one structural difference worth stating.
 *
 * ## A shelf has no cursor, and it is not an omission
 *
 * `/search` pages because somebody asked a question and may want more of the
 * answer. A shelf is a band on a page — feature map §5 gives the consumer
 * "Browse" — and the reader who wants more of one wants `/search` with the
 * equivalent filters, which already exists and already pages properly.
 *
 * Minting a cursor here would also mean minting one for an ordering that
 * changes underneath it in two ways at once: a reader who joins a group changes
 * their own Recommended pool, and the daily seed rotates. `fingerprintOf` exists
 * on the search path precisely because that is hard, and the honest answer for a
 * shelf is not to promise a position in it. PRD §12 q577.
 *
 * ## Nothing here fails a page
 *
 * One shelf's query failing must not take the others with it: a discovery page
 * is several independent questions and a reader is better served by five bands
 * than by an error. A failed shelf is logged and comes back empty — the posture
 * `FeedSectionRegistry` takes for the same reason, and the one
 * `ViewerAffinityService` takes one layer down.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  DISCOVERY_SHELVES,
  PUBLIC_SEARCH_TYPES,
  discoverySeedDay,
  rankingUsesSignals,
  type DiscoveryResponse,
  type DiscoveryShelf,
  type DiscoveryShelfKey,
  type RecommendationWeights,
  type SearchEntityType,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { ConfigValueUnavailableError } from '../../config/config-store.types.js';
import { SearchIndexService } from '../index/search-index.service.js';
import {
  rankingSignatureOf,
  type RankingPoint,
  type SearchRankingPlan,
} from '../ranking/ranking-functions.js';
import { EMPTY_VIEWER_AFFINITY } from '../ranking/viewer-affinity.registry.js';
import { ViewerAffinityService, affinitySignature } from '../ranking/viewer-affinity.service.js';
import {
  BUSINESS_DIGESTS,
  type BusinessDigestsPort,
} from '../../business/digest/business-digest.port.js';
import { decorateWithDigests } from '../query/digest-decorator.js';
import { decorateWithCertifications } from '../query/certified-decorator.js';
import {
  CERTIFIED_BUSINESSES,
  type CertifiedBusinessesPort,
} from '../../monetization/partners/partners.types.js';
import { toResultCard } from '../query/result-card.presenter.js';
import {
  buildShelfBody,
  indexesFor,
  shelfIsDrawable,
  shelfNeedsLocation,
  type DiscoveryPlan,
} from './discovery-pools.js';

/** Who is asking, and from where. */
export interface DiscoveryContext {
  /** Alpha-2, from `request.geo`. Never a value the caller supplied. */
  readonly region?: string | undefined;
  /** The account, when there is one. Read only through `ViewerAffinityService`. */
  readonly userId?: string | undefined;
  /** Where the caller is, when the request carried a point. */
  readonly point?: RankingPoint | null;
  readonly now?: Date;
}

export interface DiscoveryRequest {
  /** Which shelves to draw. Absent means all of them, in catalogue order. */
  readonly shelves?: readonly DiscoveryShelfKey[] | undefined;
  readonly limit?: number | undefined;
}

@Injectable()
export class DiscoveryService {
  private readonly logger = new Logger(DiscoveryService.name);

  constructor(
    private readonly index: SearchIndexService,
    private readonly config: ConfigStore,
    /*
     * `@Optional()` for `SearchService`'s reason: a composition root that
     * builds the search graph without the viewer-side services draws shelves
     * with no affinity, which is exactly what a logged-out reader already gets.
     */
    @Optional() private readonly affinity?: ViewerAffinityService,
    /** P84b · `BIZ-6`: the AI snippet and the popular offerings. Optional again. */
    @Optional() @Inject(BUSINESS_DIGESTS) private readonly digests?: BusinessDigestsPort,
    /** TASK-106o · q1101: the Certified Partner badge, per shelf. Optional again. */
    @Optional()
    @Inject(CERTIFIED_BUSINESSES)
    private readonly certified?: CertifiedBusinessesPort,
  ) {}

  async shelves(
    request: DiscoveryRequest,
    context: DiscoveryContext = {},
  ): Promise<DiscoveryResponse> {
    const now = context.now ?? new Date();
    const configContext = context.region === undefined ? {} : { region: context.region };
    const plan = await this.planFor(request, context, configContext, now);

    const wanted = request.shelves ?? DISCOVERY_SHELVES;
    const shelves = await Promise.all(wanted.map(async (shelf) => this.drawShelf(shelf, plan)));

    return { shelves, seedDay: plan.seedDay };
  }

  /* ---------------------------------------------------------------- private */

  private async drawShelf(shelf: DiscoveryShelfKey, plan: DiscoveryPlan): Promise<DiscoveryShelf> {
    const unavailableReason = shelfNeedsLocation(shelf, plan) ? 'location_required' : null;
    if (!shelfIsDrawable(shelf, plan)) return { key: shelf, items: [], unavailableReason };

    try {
      const hits = await this.index.search(indexesFor(shelf, plan), buildShelfBody(shelf, plan));
      const cards = hits.hits.map((hit) =>
        toResultCard(hit, {
          point: plan.point,
          // `SRCH-5`'s labelling is a search concept: a shelf pins no
          // editorial slot and runs no auction, so nothing on it is
          // sponsored. `sponsorship` may still *weigh* a paid placement, the
          // distinction ADR-093 §8 draws.
          sponsored: false,
          now: plan.now,
        }),
      );
      return {
        key: shelf,
        // P84b: one batched read **per shelf**, not per page — a shelf is
        // drawn on its own and fails on its own, and threading one read
        // through six concurrent draws would make them wait for each other.
        items: await decorateWithCertifications(
          await decorateWithDigests(cards, this.digests),
          this.certified,
        ),
        unavailableReason,
      };
    } catch (error) {
      // One shelf, not the page. See the header.
      this.logger.error(
        `could not draw the "${shelf}" shelf: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { key: shelf, items: [], unavailableReason };
    }
  }

  private async planFor(
    request: DiscoveryRequest,
    context: DiscoveryContext,
    configContext: { region?: string },
    now: Date,
  ): Promise<DiscoveryPlan> {
    const point = context.point ?? null;

    const [scales, enabledTypes, limit, ranking] = await Promise.all([
      this.config.get('ranking.scales', configContext),
      this.enabledTypes(configContext),
      this.resolveLimit(request.limit, configContext),
      this.resolveRanking(point, now, configContext, context),
    ]);

    return {
      ranking,
      scales,
      point,
      region: context.region ?? 'global',
      seedDay: discoverySeedDay(now),
      now,
      limit,
      enabledTypes,
    };
  }

  /**
   * The administrator's ordering, or `null` where nothing is weighted.
   *
   * `SearchService.resolveRanking`'s twin, reading `recommendation.weights`
   * instead of `ranking.weights`. The two are not folded into one method
   * because the *only* thing they share is the plan they produce, and a single
   * method taking a key name would read as though the two settings were one.
   *
   * The scales and the rating ceiling are read whether or not a weight uses
   * them, for the reason the search path states: they are cheap cached config
   * reads, and branching on which terms are non-zero would put the catalogue's
   * shape in two places.
   */
  private async resolveRanking(
    point: RankingPoint | null,
    now: Date,
    configContext: { region?: string },
    context: DiscoveryContext,
  ): Promise<SearchRankingPlan | null> {
    const weights = await this.recommendationWeights(configContext);
    if (!rankingUsesSignals(weights)) return null;

    const [scales, ratingScaleMax] = await Promise.all([
      this.config.get('ranking.scales', configContext),
      this.config.get('review.rating_scale_max'),
    ]);

    const affinity =
      this.affinity === undefined
        ? EMPTY_VIEWER_AFFINITY
        : await this.affinity.affinityOf(context.userId);

    return {
      weights,
      scales,
      ratingScaleMax,
      affinity,
      point,
      now,
      /*
       * Nothing reads this on a shelf — there is no cursor to fingerprint. It
       * is computed anyway because `SearchRankingPlan` declares it and a plan
       * with a lie in it is worse than a plan with an unused field; and because
       * the moment a shelf does gain a cursor, the thing it would need is
       * already correct rather than remembered.
       */
      signature: rankingSignatureOf(weights, scales, ratingScaleMax, affinitySignature(affinity)),
    };
  }

  /** `recommendation.weights`, or `null` when nobody has set them. */
  private async recommendationWeights(configContext: {
    region?: string;
  }): Promise<RecommendationWeights | null> {
    try {
      return await this.config.get('recommendation.weights', configContext);
    } catch (error) {
      if (error instanceof ConfigValueUnavailableError) return null;
      throw error;
    }
  }

  /**
   * The types a shelf may draw from: the public four, after
   * `search.index_rules`.
   *
   * `PUBLIC_SEARCH_TYPES` first and always, for ADR-073's reason: `people` is
   * maintained by the same indexer and read only by `modules/dating`, and no
   * config row may make a dating profile appear on a browse shelf.
   */
  private async enabledTypes(configContext: {
    region?: string;
  }): Promise<readonly SearchEntityType[]> {
    const rules = await this.config.get('search.index_rules', configContext);
    return PUBLIC_SEARCH_TYPES.filter((type) => rules[type]);
  }

  private async resolveLimit(
    requested: number | undefined,
    configContext: { region?: string },
  ): Promise<number> {
    const [fallback, ceiling] = await Promise.all([
      this.config.get('search.default_result_count', configContext),
      this.config.get('search.max_result_count', configContext),
    ]);
    return Math.min(requested ?? fallback, ceiling);
  }
}
