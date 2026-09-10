/**
 * Every number the masonry runs on, resolved from `config` (`HOME-7`, PDD §7).
 *
 * > "Feed rules (featured weight, randomization seed, freshness, geo,
 * > breakpoints) are admin-configurable"
 *
 * One place resolves them, and both callers use it: `MasonryService` ranking a
 * page and `/admin/feed/rules` rendering the console. That is the point — a
 * console showing numbers it resolved its own way would eventually disagree
 * with the feed it claims to describe, which is the same argument
 * `AdminSearchController` makes for reading through `ConfigStore` rather than
 * beside it.
 *
 * ## Region scope is passed, not inferred
 *
 * Five of the nine keys are `region`-scoped, because a market with a dense
 * catalogue wants freshness and proximity to count for more than one with fifty
 * listings. `ConfigStore` resolves **brand > plan > region > global**, so the
 * caller hands over the country and the store does the rest — and no code here
 * branches on a country name, which CLAUDE.md prohibits outright.
 *
 * A request that resolved no country passes `{}` rather than a made-up one, so
 * the chain falls to `global`. `MASONRY_GLOBAL_REGION` is a key *component*,
 * never a config scope: `region:global` is not a scope token
 * `ConfigScopeTokenSchema` accepts, and writing one would be a row nothing ever
 * resolves.
 *
 * ## Nine reads, one round trip's worth
 *
 * `Promise.all` over nine `ConfigStore.get` calls. Each is an `MGET` against
 * the Redis cache that misses only on the first read after a write, so this is
 * one pipeline in the steady state — and it happens once per *ordering*, not
 * once per page, because `MasonryService` resolves the rules to decide whether
 * a cached ordering is still the right one.
 */

import { Injectable } from '@nestjs/common';
import {
  MASONRY_GLOBAL_REGION,
  type ConfigContext,
  type FeedRules,
  type MasonryRankingPlan,
} from '@jeiger/contracts';

import { ConfigStore } from '../config/config-store.service.js';

@Injectable()
export class FeedRulesService {
  constructor(private readonly config: ConfigStore) {}

  /**
   * The nine rows, for one region.
   *
   * @param region ISO-3166 alpha-2, or `MASONRY_GLOBAL_REGION` for a request
   *   that resolved no country. Never a caller-supplied value.
   */
  async rulesFor(region: string): Promise<FeedRules> {
    const scope: ConfigContext = region === MASONRY_GLOBAL_REGION ? {} : { region };

    const [
      weights,
      featuredRatio,
      freshnessHalfLifeHours,
      proximityRadiusKm,
      seedRotationHours,
      columns,
      pageSize,
      maxRankedItems,
      orderCacheSeconds,
    ] = await Promise.all([
      this.config.get('feed.masonry_weights', scope),
      // PDD §21's own key, catalogued with the cost-share group where PDD's
      // appendix puts it. `region`-scoped like the rest of the feed's rules.
      this.config.get('masonry_featured_ratio', scope),
      this.config.get('feed.freshness_half_life_hours', scope),
      this.config.get('feed.proximity_radius_km', scope),
      this.config.get('feed.seed_rotation_hours', scope),
      this.config.get('feed.columns', scope),
      this.config.get('feed.page_size', scope),
      this.config.get('feed.max_ranked_items', scope),
      this.config.get('feed.order_cache_seconds', scope),
    ]);

    return {
      weights,
      featuredRatio,
      freshnessHalfLifeHours,
      proximityRadiusKm,
      seedRotationHours,
      columns,
      pageSize,
      maxRankedItems,
      orderCacheSeconds,
    };
  }

  /**
   * The rules as the scorer's plan, plus the media ladder's top rung.
   *
   * `imageReferenceWidth` is the one input that is not a `feed.*` key: PDD §7's
   * `image_quality` is how far up `media.image_variants` an image got, and that
   * ladder belongs to `MED-1` and its own console. Reading it here rather than
   * duplicating the number is what stops the feed's idea of "a full-quality
   * image" drifting from the pipeline's the day an operator changes the ladder.
   *
   * A ladder with no rungs cannot happen — the catalogue's schema requires at
   * least one — but the fallback is stated rather than assumed, because the row
   * is administrator-supplied and this is a division.
   */
  async planFor(region: string, rules: FeedRules): Promise<MasonryRankingPlan> {
    const scope: ConfigContext = region === MASONRY_GLOBAL_REGION ? {} : { region };
    const ladder = await this.config.get('media.image_variants', scope);
    const topRung = ladder.reduce((widest, rung) => Math.max(widest, rung.width), 0);

    return {
      weights: rules.weights,
      freshnessHalfLifeHours: rules.freshnessHalfLifeHours,
      proximityRadiusKm: rules.proximityRadiusKm,
      // Zero would make every image score zero rather than throwing; the
      // scorer clamps on it. See `masonryTerms`.
      imageReferenceWidth: topRung,
    };
  }
}
