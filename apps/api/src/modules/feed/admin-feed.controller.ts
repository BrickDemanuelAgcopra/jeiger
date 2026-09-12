/* oxlint-disable no-await-in-loop -- the rules write applies at most nine
   `ConfigStore.set` calls in order, each of which takes a `FOR UPDATE` lock and
   writes an audit row. Running them concurrently would interleave nine
   transactions on one table for no gain, and would make the audit order
   non-deterministic. The `AdminSearchController` argument, unchanged. */
/**
 * `/admin/feed` — `HOME-7`, and feature map §40's *Home Feed ├ Masonry Rules ├
 * Featured Products*.
 *
 * **Every route carries `@AdminOnly()` *and* names a permission**, which is the
 * rule `admin-routes.e2e.test.ts` sweeps the shipped router for. Reads take
 * `permission.feed.read` — non-mutating, so the Read-only Auditor holds it by
 * derivation — and the write takes `permission.feed.edit`, which it does not.
 *
 * ## The rules are written through `ConfigStore`, not beside it
 *
 * All nine are `config` rows, and `ConfigStore.set` is what validates a value
 * against the catalogue and writes the `admin_audit` row **in the same
 * transaction**. A second writer here would be the same settings edited in two
 * places with two audit actions — the argument `AdminSearchController` and
 * `AdminProductsController` both record.
 *
 * What this route adds is the *shape* of the console: one read that resolves
 * all nine and one write that takes all nine, so the Masonry Rules screen is
 * one request rather than nine `/admin/config` calls whose keys it has to know.
 *
 * ## A region is a scope, and it is checked rather than assumed
 *
 * Five of the nine keys are `region`-scoped, because a dense market wants
 * freshness and proximity to count for more than a thin one. The other four are
 * not: a page size and a cache TTL are platform facts, and the column ladder is
 * a brand's.
 *
 * So naming a region and then a platform-wide key is a **400**, not a silent
 * `region:US` row for `feed.page_size` that resolves for one country and
 * confuses everybody who reads the table afterwards. `ConfigScopeLevel`'s own
 * documentation says the catalogue's scope is intent rather than enforcement —
 * this is the console choosing to enforce it, because a console is where an
 * operator learns what a setting is *for*.
 *
 * ## A change is not instant, and the response says so
 *
 * Ranked orderings are cached per region for `feed.order_cache_seconds` and are
 * **not** swept: a `SCAN` over a keyspace shared with sessions, quotas and four
 * other caches is the operation that takes a production Redis down, and the
 * entries expire on their own. So the write answers with
 * `takesEffectWithinSeconds` rather than pretending the feed has already
 * changed — the same honesty `AdminSearchController` shows about a synonym
 * edit needing a reindex.
 *
 * ## Featuring a product is not here
 *
 * *Featured Products* is a **read**. Paid placement is `masonry.featured.buy`,
 * resolved against the owning business's plan limit by
 * `PUT /businesses/:id/products/:id/featured`; an administrator flipping the
 * column from this console would be the placement with nothing paid. The
 * argument `ProductWriteSchema` records for leaving `featured` out of it, and
 * ADR-027 §1.
 */

import { BadRequestException, Body, Controller, Get, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  CONFIG_SCOPE_GLOBAL,
  CountryCodeSchema,
  DEFAULT_PAGE_SIZE,
  MASONRY_GLOBAL_REGION,
  type ConfigScopeToken,
} from '@jeiger/contracts';

import { PRODUCT_FEED, type ProductFeedPort } from '../business/products/product-feed.port.js';
import { Inject } from '@nestjs/common';
import { ConfigStore } from '../config/config-store.service.js';
import { AdminOnly, RequiresPermission } from '../config/rbac/roles.guard.js';
import { CurrentUser } from '../identity/current-user.decorator.js';
import type { Principal } from '../identity/identity.types.js';
import {
  CardActionsQueryDto,
  CardActionsResponse,
  FeaturedProductsQueryDto,
  FeaturedProductsResponse,
  FeedRulesResponse,
  FeedRulesScopeDto,
  UpdateFeedRulesDto,
} from './dto/admin-feed.dto.js';
import { FeedRulesService } from './feed-rules.service.js';

/**
 * Which config key each console field writes, and whether a region may scope it.
 *
 * A total map over the writable fields, so a field added to
 * `UpdateFeedRulesDto` without a key here is a compile error rather than a
 * silently ignored edit. `regional: false` is what produces the 400 above.
 */
const RULE_KEYS = {
  weights: { key: 'feed.masonry_weights', regional: true },
  featuredRatio: { key: 'masonry_featured_ratio', regional: true },
  freshnessHalfLifeHours: { key: 'feed.freshness_half_life_hours', regional: true },
  proximityRadiusKm: { key: 'feed.proximity_radius_km', regional: true },
  seedRotationHours: { key: 'feed.seed_rotation_hours', regional: true },
  columns: { key: 'feed.columns', regional: false },
  pageSize: { key: 'feed.page_size', regional: false },
  maxRankedItems: { key: 'feed.max_ranked_items', regional: false },
  orderCacheSeconds: { key: 'feed.order_cache_seconds', regional: false },
} as const satisfies Record<
  keyof UpdateFeedRulesDto,
  { key: Parameters<ConfigStore['set']>[0]; regional: boolean }
>;

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/feed', version: '1' })
export class AdminFeedController {
  constructor(
    private readonly rules: FeedRulesService,
    private readonly config: ConfigStore,
    @Inject(PRODUCT_FEED) private readonly products: ProductFeedPort,
  ) {}

  /* ----------------------------------------------------------------- rules */

  @Get('rules')
  @RequiresPermission('permission.feed.read')
  @ApiOperation({
    summary: 'The masonry feed rules, resolved.',
    description:
      'The five ranking weights, the featured interleave, the freshness and proximity scales, ' +
      'the seed rotation, the column ladder and the paging bounds — as one region actually ' +
      'resolves them, through the same service the feed itself reads.',
  })
  @ApiOkResponse({ type: FeedRulesResponse })
  async rulesFor(@Query() query: FeedRulesScopeDto): Promise<FeedRulesResponse> {
    const region = parseRegion(query.region);
    const resolved = await this.rules.rulesFor(region);

    return { ...resolved, takesEffectWithinSeconds: resolved.orderCacheSeconds };
  }

  @Put('rules')
  @RequiresPermission('permission.feed.edit')
  @ApiOperation({
    summary: 'Edit the masonry feed rules.',
    description:
      'Each named field is one `ConfigStore.set`, validated against the catalogue and audited. ' +
      'Naming a region alongside a platform-wide setting (`pageSize`, `maxRankedItems`, ' +
      '`orderCacheSeconds`, `columns`) is a 400.',
  })
  @ApiOkResponse({ type: FeedRulesResponse })
  async updateRules(
    @CurrentUser() principal: Principal,
    @Query() query: FeedRulesScopeDto,
    @Body() body: UpdateFeedRulesDto,
  ): Promise<FeedRulesResponse> {
    const region = parseRegion(query.region);
    const scoped = region !== MASONRY_GLOBAL_REGION;
    const scope: ConfigScopeToken = scoped ? `region:${region}` : CONFIG_SCOPE_GLOBAL;

    const writes: [Parameters<ConfigStore['set']>[0], unknown][] = [];
    for (const [field, meta] of Object.entries(RULE_KEYS)) {
      const value = body[field as keyof UpdateFeedRulesDto];
      if (value === undefined) continue;

      if (scoped && !meta.regional) {
        throw new BadRequestException(
          `${field} is a platform-wide setting and cannot be scoped to a region.`,
        );
      }
      writes.push([meta.key, value]);
    }

    if (writes.length === 0) {
      throw new BadRequestException('Name at least one rule to change.');
    }

    for (const [key, value] of writes) {
      await this.config.set(key, scope, value, principal.id);
    }

    return this.rulesFor(query);
  }

  /* ------------------------------------------------------ featured products */

  @Get('featured-products')
  @RequiresPermission('permission.feed.read')
  @ApiOperation({
    summary: 'Every product holding paid masonry placement.',
    description:
      'Read-only. Every status is listed, including archived and rejected — a featured product ' +
      'that is not live is placement paid for a card nobody sees, and it is the row this screen ' +
      'exists to surface. Featuring one is `PUT /businesses/:id/products/:id/featured`, which ' +
      'checks the owning plan’s `masonry.featured.buy` limit.',
  })
  @ApiOkResponse({ type: FeaturedProductsResponse })
  async featuredProducts(
    @Query() query: FeaturedProductsQueryDto,
  ): Promise<FeaturedProductsResponse> {
    const page = await this.products.featured({
      ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
      offset: query.offset ?? 0,
    });

    return {
      items: page.items.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() })),
      total: page.total,
    };
  }

  /* ---------------------------------------------------------- card actions */

  /**
   * `HOME-6`'s seven counters, summed and ranked.
   *
   * Read-only, and there is nothing here to write: the counters are a roll-up
   * of `product_actions` in Cassandra, and a console able to edit them would be
   * a console able to invent engagement.
   *
   * Filed under *Home Feed* because feature map §40 files the screen there,
   * read through `PRODUCT_FEED` because `product_stats` is `modules/business`'s
   * table — the same arrangement, and the same reason, as the featured list
   * above.
   */
  @Get('card-actions')
  @RequiresPermission('permission.feed.read')
  @ApiOperation({
    summary: 'Card-action counts across the catalogue, and the products carrying the most.',
    description:
      'The totals are over every product with a `product_stats` row whatever its status — a like ' +
      'on a product that has since been archived still happened — so each leaderboard row ' +
      'carries its own status. `lastAggregatedAt` is null until the debounced roll-up has run, ' +
      'which is how "zero" and "not counted yet" stay distinguishable.',
  })
  @ApiOkResponse({ type: CardActionsResponse })
  async cardActions(@Query() query: CardActionsQueryDto): Promise<CardActionsResponse> {
    const sortedBy = query.sortBy ?? 'likes';
    const report = await this.products.cardActions({
      sortBy: sortedBy,
      limit: query.limit ?? DEFAULT_PAGE_SIZE,
    });

    return { ...report, sortedBy };
  }
}

/**
 * A query parameter to a region token, or a 400.
 *
 * Validated with `CountryCodeSchema` rather than passed through: the value ends
 * up in a `config` scope token, and `region:not-a-country` would be a row
 * nothing ever resolves — a setting an operator believes they have changed and
 * have not, which is the failure `ConfigScopeTokenSchema` exists to prevent. It
 * is caught here so the message names the parameter rather than the column.
 */
function parseRegion(region: string | undefined): string {
  if (region === undefined || region === '') return MASONRY_GLOBAL_REGION;

  const parsed = CountryCodeSchema.safeParse(region);
  if (!parsed.success) {
    throw new BadRequestException('region must be an ISO-3166-1 alpha-2 country code.');
  }
  return parsed.data;
}
