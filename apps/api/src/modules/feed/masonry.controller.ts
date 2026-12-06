/**
 * `GET /feed/masonry` — `HOME-1`, the home page.
 *
 * **`@Public()`**, and that is the whole shape of this surface: the masonry is
 * a directory of local businesses' products, it is what a search engine and a
 * first-time visitor see, and requiring an account to look at a shop window
 * would be a different product. A logged-in caller gets the same cards with
 * their own `can()` answers attached — `HOME-3`'s Gift and Create Event resolve
 * against their plan, and a logged-out visitor is refused both with
 * `reason: 'plan'`, which is the upsell.
 *
 * ## Every ranking input comes from the server
 *
 * The query takes a cursor, a limit and a category, and nothing else. Not the
 * region, not a position, not the seed. `entitlement-context.ts` states the
 * rule and it applies here twice over: `request.geo` is written by
 * `GeoContextMiddleware` from edge headers, so a caller cannot ask to be
 * treated as though they were somewhere else — which would let anybody read a
 * region's feed, and would let a business inflate its own placement by claiming
 * to be next door to itself.
 *
 * The **seed** is the same argument in a different coat. A caller who could
 * name one could enumerate orderings until their own products came out on top,
 * and `masonry_featured_ratio` is a thing businesses pay for. It comes from
 * Redis, per region, per day.
 *
 * ## The flag refusal is a 403 with a reason, not a 404
 *
 * `masonry_home_v2` is off by default and PDD §19 rolls it 10% → 100%, so a
 * client will meet the refusal in normal operation and has to be able to tell
 * it from an error. It answers exactly as PDD §6 step 1 does — 403 with
 * `details.reason = 'flag'` — which the client SDK already renders as "hide
 * this control", and which is how P29's home page knows to fall back to the v1
 * layout rather than showing a broken screen.
 *
 * A 404 would say the route does not exist, which is not true and gives a
 * client nothing to branch on.
 */

import { Controller, ForbiddenException, Get, Query, Req } from '@nestjs/common';
import { ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator.js';
import { buildEntitlementContext } from '../entitlement/can/entitlement-context.js';
import type { EntitlementRequest } from '../entitlement/can/entitlement-context.js';
import { buildFlagContext } from '../flags/flag-context.js';
import { buildRequestContext } from '../identity/request-context.js';
import type { FlagRequestContext } from '../flags/flag-context.js';
import { MasonryCategoriesResponse, MasonryQueryDto, MasonryPageResponse } from './dto/feed.dto.js';
import { FeedDisabledError, MasonryService } from './masonry.service.js';

/**
 * The slice of the request this reads.
 *
 * The intersection of what the two context builders already take, plus the
 * coordinates `GeoContextMiddleware` writes for the proximity term. Structural
 * rather than Express's `Request`, as everywhere else here — it is what lets a
 * controller test hand over an object literal.
 */
type MasonryHttpRequest = EntitlementRequest &
  FlagRequestContext & {
    geo?: { country?: string; city?: string; latitude?: number; longitude?: number };
    ip?: string;
    headers?: Record<string, string | string[] | undefined>;
  };

@ApiTags('feed')
@Controller({ path: 'feed', version: '1' })
export class MasonryController {
  constructor(private readonly masonry: MasonryService) {}

  /*
   * Declared before `masonry` only for reading order: the two paths are both
   * literal, so neither can shadow the other.
   */
  @Get('masonry/categories')
  @Public()
  @ApiOperation({
    summary: 'The product categories that have something in them.',
    description:
      'Every product category at least one product the masonry could show is filed under, ' +
      'with no region applied. The home page, its chips and the header draw only these kinds ' +
      '(TASK-273: the tree mirrors Yelp’s list).',
  })
  @ApiOkResponse({ type: MasonryCategoriesResponse })
  async masonryCategories(): Promise<MasonryCategoriesResponse> {
    return { categoryIds: await this.masonry.categoriesInUse() };
  }

  @Get('masonry')
  @Public()
  @ApiOperation({
    summary: 'The product masonry home feed.',
    description:
      'Featured products interleaved at `masonry_featured_ratio`, never two cards of one ' +
      'business adjacent, shuffled by a per-region daily seed so pagination is stable. Carries ' +
      'the column ladder, the caller’s card-action availability and any CMS bands, so a home ' +
      'page is one request.',
  })
  @ApiOkResponse({ type: MasonryPageResponse })
  @ApiForbiddenResponse({
    description:
      '`masonry_home_v2` is off for this caller. `details.reason` is `flag`, exactly as a PDD §6 ' +
      'step 1 refusal — render the v1 home page rather than an error.',
  })
  async masonryFeed(
    @Req() request: MasonryHttpRequest,
    @Query() query: MasonryQueryDto,
  ): Promise<MasonryPageResponse> {
    try {
      const client = buildRequestContext({ ip: request.ip, headers: request.headers ?? {} });
      const page = await this.masonry.page({
        principal: request.user?.id === undefined ? null : { id: request.user.id },
        geo: request.geo ?? {},
        flagContext: buildFlagContext(request, { platform: client.platform }),
        // P79: the sponsored cards' viewer key and platform. Never stored.
        client: { ip: client.ip, userAgent: client.userAgent, platform: client.platform },
        entitlementContext: buildEntitlementContext(request),
        ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
        ...(query.locale === undefined ? {} : { locale: query.locale }),
        ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
        ...(query.limit === undefined ? {} : { limit: query.limit }),
        // Resolved once per request, so a page cannot straddle midnight
        // between the seed lookup and the freshness term.
        now: new Date(),
      });

      return page as MasonryPageResponse;
    } catch (error) {
      if (error instanceof FeedDisabledError) {
        throw new ForbiddenException({ message: error.message, reason: 'flag' });
      }
      throw error;
    }
  }
}
