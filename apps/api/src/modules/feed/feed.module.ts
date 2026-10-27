/**
 * `modules/feed` — the Pinterest-style product masonry (PDD §4, §7, `HOME-*`).
 *
 * **No entities, no store, no migration.** That is the notable thing about this
 * module and it is deliberate: the masonry owns a *ranking*, not a table. Every
 * row it reads belongs to somebody else — `products`, `businesses` and
 * `product_stats` to `modules/business`, `media` to `modules/content`,
 * `config` and `feature_flags` to their own — and it reaches all of them
 * through narrow ports and `@Global()` services, never through a repository.
 *
 * What it owns instead is three pure rules (in `@jeiger/contracts`, so the
 * admin console and the clients apply the identical ones), a Redis seed, a
 * Redis ordering cache and two controllers.
 *
 * ## What it reaches for, and how
 *
 * | Dependency | Why | Reached through |
 * | --- | --- | --- |
 * | `PRODUCT_FEED` | the candidate pool, the card rows, the featured list | `@Global()` `BusinessModule` |
 * | `MEDIA_CARDS` | `HOME-2`'s product image, as URLs | `@Global()` `ContentModule` |
 * | `FlagsService` | `masonry_home_v2` — the whole v2 feed | `@Global()` `FlagsModule` |
 * | `EntitlementResolver` | `HOME-3`'s action availability, per page | `@Global()` `EntitlementModule` |
 * | `ConfigStore` | every number `HOME-7` names (PDD §21) | `@Global()` `ConfigModule` |
 * | `@InjectRedis('cache')` | the daily seed and the ranked ordering | `@Global()` `infra` |
 * | `PAYOUT_ACCOUNTS` (optional) | TASK-193: which of a page's businesses can be paid for a gift (q1302) | `@Global()` `CommerceModule` |
 *
 * Every one is an exported port or service from a global module, so this module
 * imports nothing at all.
 *
 * ## Not `@Global()`, and exporting one thing
 *
 * `FeedSectionRegistry` — feature map §6's "CMS hero & sections" seam, which
 * **P90** registers a provider into. It is exported rather than global because
 * exactly one module will ever use it, and because a registry nobody has
 * claimed is what makes an empty `sections` array a decision rather than an
 * omission.
 *
 * ## No `forRoot({ processors })`, and no place in `api-worker`
 *
 * There is no queue and no processor here. The masonry ranks on the read path,
 * inside a cache window, because the alternative — a worker maintaining a
 * materialised ordering — would be a second copy of the products every write
 * has to keep in step with, for a feature whose whole ordering is thrown away
 * and rebuilt every `feed.order_cache_seconds` anyway.
 *
 * Nor is there a data-rights contributor: nothing here holds a row about a
 * person. The seed is per *region*, the ordering is per region and anchor, and
 * `product_action_log` — which does record what somebody looked at — belongs to
 * `modules/business` and is erased there. So this module is absent from
 * `api-worker.module.ts` deliberately, which is the one case CLAUDE.md's rule
 * about that file permits.
 */

import { Module } from '@nestjs/common';

import { AdminFeedController } from './admin-feed.controller.js';
import { FeedOrderCache } from './feed-order.cache.js';
import { FeedRulesService } from './feed-rules.service.js';
import { FeedSectionRegistry } from './feed-section.registry.js';
import { MasonryController } from './masonry.controller.js';
import { MasonrySeedService } from './masonry-seed.service.js';
import { MasonryService } from './masonry.service.js';

@Module({
  controllers: [MasonryController, AdminFeedController],
  providers: [
    MasonryService,
    MasonrySeedService,
    FeedOrderCache,
    FeedRulesService,
    FeedSectionRegistry,
  ],
  exports: [FeedSectionRegistry],
})
export class FeedModule {}
