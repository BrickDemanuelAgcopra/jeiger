/**
 * A business's page upgrades, posts and portfolio, from its dashboard
 * (P82 · `PAGE-1`; feature map §25).
 *
 * Three permissions, and the split is what each route actually does:
 *
 * | Routes | Permission | Why |
 * | --- | --- | --- |
 * | the logo, the custom CTA, the slideshow | `permission.business.edit` | §38 puts the listing's own presentation under the listing, beside the photos and the highlights |
 * | posts, the portfolio | `permission.marketing.manage` | §38's Marketing role is described as "Posts, portfolio, branding, ads" in as many words |
 *
 * **`@Requires` is on what the plan sells, and on nothing else.**
 * `@Requires('branding')` gates writing a logo; `@Requires('portfolio')` gates
 * writing an album, with `@WithBusinessCategoryContext()` at the class so
 * `TAX-4`'s category rule is step 3's input. A **post carries neither**, and
 * that is deliberate: §29's entitlement matrix does not name posts, so
 * inventing a key to gate them would be inventing a requirement — the
 * `business_posts` flag and `permission.marketing.manage` are the whole gate
 * (PRD §12 q545), and the sweep waives the routes `universal`.
 *
 * **Clearing is never gated.** Removing a post, taking an album down and
 * clearing a logo carry no `@Requires` — a business whose plan lapsed must
 * still be able to take its own content down, the rule P81b states for
 * reservations.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { PageAdvertising, PortfolioAlbumStatus } from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { buildFlagContext, type FlagRequestContext } from '../../flags/flag-context.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { WithBusinessCategoryContext } from '../category-context.guard.js';
import { PortfolioService } from '../portfolio/portfolio.service.js';
import { BUSINESS_BRANDING, type BusinessBrandingPort } from './business-branding.port.js';
import { BusinessPostService } from '../posts/business-post.service.js';
import {
  AlbumWriteDto,
  PageBrandingDto,
  PostListQueryDto,
  PostRemoveDto,
  PostWriteDto,
  ReorderDto,
} from './business-page.dto.js';
import { PageBrandingService, type BrandingView } from './page-branding.service.js';
import {
  toAlbum,
  toOwnerPost,
  type OwnerPostView,
  type PortfolioAlbumView,
} from './business-page.views.js';
import type { PortfolioRulesView } from '../portfolio/portfolio.service.js';

const EDIT = 'permission.business.edit' as const;
const MARKETING = 'permission.marketing.manage' as const;
const SCOPE = { scopeParam: 'businessId' } as const;
const DEFAULT_PAGE = { limit: 20, offset: 0 } as const;

/**
 * What {@link buildFlagContext} reads off the request.
 *
 * The posts routes ask `business_posts` themselves, because they carry no
 * `@Requires()` for the guard to ask it for them — see
 * `BusinessPostService.flagOn`, which is where P82b found the flag nobody read.
 */
export type BusinessPageHttpRequest = FlagRequestContext;

@ApiTags('business-page')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId', version: '1' })
export class BusinessPageController {
  constructor(
    private readonly branding: PageBrandingService,
    private readonly posts: BusinessPostService,
    private readonly portfolio: PortfolioService,
    @Inject(BUSINESS_BRANDING) private readonly pageRights: BusinessBrandingPort,
  ) {}

  /* ------------------------------------------------------ the upgrades */

  @Patch('page')
  @RequiresPermission(EDIT, SCOPE)
  @Requires('branding')
  @ApiOperation({
    summary: 'The listing’s logo, custom call to action and photo slideshow.',
    description:
      '§25’s Upgrade package. Refused `plan` without `branding`; a CTA naming an action this ' +
      'listing cannot offer is accepted and simply does not render.',
  })
  @ApiOkResponse({ description: 'What the page now carries.' })
  async setBranding(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: PageBrandingDto,
  ): Promise<BrandingView> {
    // `BrandingView` rather than two of its three fields: the handler has
    // always answered with the CTA as well, and a narrower declared type put
    // it on the wire and out of the OpenAPI document (found by TASK-082b,
    // whose dashboard re-renders from this answer).
    return this.branding.set(businessId, body, principal.id);
  }

  @Delete('page')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(EDIT, SCOPE)
  @ApiOperation({
    summary: 'Clear the logo, the custom call to action and the slideshow.',
    description:
      'Never gated by a plan: a lapsed listing must be able to take its own branding down.',
  })
  @ApiNoContentResponse()
  async clearBranding(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await this.branding.clear(businessId, principal.id);
  }

  /**
   * TASK-326 · whether this listing's own page is kept clear of other
   * businesses' advertising. **The ad server's own question**
   * (`BUSINESS_BRANDING.keepsCompetitorsOut`, which is what
   * `AdServer.unitsFor` asks before it serves `business_page`), so the line the
   * dashboard draws and what the page serves cannot disagree. Not
   * `GET /me/can?businessId=`: no route gates `page.no_competitor_ads`, so that
   * read would answer for the caller's own account and miss an add-on bought
   * for this one listing. A read, so it carries no `@Requires()`; a failed
   * lookup is an error here, and the dashboard then says nothing.
   *
   * Under `page/`, for the reason `page/posts` is.
   */
  @Get('page/advertising')
  @RequiresPermission(EDIT, SCOPE)
  @ApiOperation({
    summary: 'Whether this listing’s page is kept clear of other businesses’ advertising.',
  })
  @ApiOkResponse({ description: 'The answer the ad server gives for this listing’s page.' })
  async pageAdvertising(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<PageAdvertising> {
    return { competitorAdsRemoved: await this.pageRights.keepsCompetitorsOut(businessId) };
  }

  /* ----------------------------------------------------------- posts */

  /**
   * **`page/posts`, not `posts`** — and the reason is a shadowed route.
   *
   * `BusinessesController` is registered first (a test asserts that order, so
   * a slug still reaches the public reads) and carries
   * `GET /businesses/:idOrSlug/posts`. Nest matches in declaration order and
   * does **not** fall through, so a dashboard read of `…/:businessId/posts`
   * was answered by the *public* route: published posts only, the visitor's
   * projection, and `?status=` refused as a property that should not exist.
   * The console showed an empty list for a post it had just written.
   *
   * That is the P54 rule one level up — a literal beside a parameterised route,
   * across two controllers rather than two methods — and
   * `test/route-shadowing.e2e.test.ts` now holds every GET pair to a list.
   */
  @Get('page/posts')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'This listing’s posts, in every state.' })
  @ApiOkResponse({ description: 'The posts and how many there are.' })
  async listPosts(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: PostListQueryDto,
  ): Promise<{ items: OwnerPostView[]; total: number }> {
    const { items, total } = await this.posts.listForOwner(
      businessId,
      query.status ?? ['draft', 'scheduled', 'published', 'expired'],
      { limit: query.limit ?? DEFAULT_PAGE.limit, offset: query.offset ?? DEFAULT_PAGE.offset },
    );
    return { items: items.map(toOwnerPost), total };
  }

  @Post('posts')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Write a post — a draft, a scheduled one, or one that goes live now.',
    description:
      'No `@Requires()`: §29’s matrix sells no posts tier, so the gate is this permission and ' +
      'the `business_posts` flag (PRD §12 q545).',
  })
  @ApiOkResponse({ description: 'The post.' })
  async createPost(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Req() request: BusinessPageHttpRequest,
    @Body() body: PostWriteDto,
  ): Promise<OwnerPostView> {
    this.posts.assertFlagOn(await this.posts.flagOn(buildFlagContext(request)));
    return toOwnerPost(await this.posts.create(businessId, writeOf(body), principal.id));
  }

  @Put('posts/:postId')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'Edit a post, or move its schedule.' })
  @ApiOkResponse({ description: 'The post.' })
  async updatePost(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUser() principal: Principal,
    @Req() request: BusinessPageHttpRequest,
    @Body() body: PostWriteDto,
  ): Promise<OwnerPostView> {
    this.posts.assertFlagOn(await this.posts.flagOn(buildFlagContext(request)));
    await this.posts.assertBelongsTo(postId, businessId);
    return toOwnerPost(await this.posts.update(postId, writeOf(body), principal.id));
  }

  @Post('posts/:postId/publish')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'Publish a draft or a scheduled post now.' })
  @ApiOkResponse({ description: 'The post, live.' })
  async publishPost(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
    @Req() request: BusinessPageHttpRequest,
  ): Promise<OwnerPostView> {
    this.posts.assertFlagOn(await this.posts.flagOn(buildFlagContext(request)));
    await this.posts.assertBelongsTo(postId, businessId);
    return toOwnerPost(await this.posts.publishNow(postId));
  }

  @Delete('posts/:postId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Take a post down.',
    description: 'A tombstone: the row survives without its body, so a case still points at it.',
  })
  @ApiNoContentResponse()
  async removePost(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('postId', ParseUUIDPipe) postId: string,
    @CurrentUser() principal: Principal,
    @Body() body: PostRemoveDto,
  ): Promise<void> {
    await this.posts.assertBelongsTo(postId, businessId);
    await this.posts.remove(postId, body.reason ?? null, principal.id);
  }

  /* ------------------------------------------------------- portfolio */

  /** `page/portfolio`, for the reason `page/posts` is — the public read shadows it. */
  @Get('page/portfolio')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'This listing’s albums, drafts included.' })
  @ApiOkResponse({ description: 'The albums, in the listing’s order.' })
  async listAlbums(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<{ items: PortfolioAlbumView[] }> {
    const statuses: PortfolioAlbumStatus[] = ['draft', 'published'];
    const albums = await this.portfolio.listFor(businessId, statuses);
    return { items: albums.map(({ album, items }) => toAlbum(album, items)) };
  }

  /**
   * The rules the album editor must **explain** and may not edit (P82b).
   *
   * `business.portfolio_labels` is the vocabulary an administrator writes and a
   * business chooses from, `…_max_albums` and `…_max_items_per_album` are the
   * bounds a write is refused against, and the currency is what an unpriced
   * cost box should be labelled in. All four are `config` rows resolved at this
   * listing's own region — so a console that hard-coded any of them would be
   * wrong the day an administrator changes one (the P54 rule).
   *
   * Declared **before** `portfolio/:albumId`, like `portfolio/order`, and the
   * route-order test covers it.
   */
  @Get('page/portfolio/rules')
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({ summary: 'The labels, limits and currency an album editor needs.' })
  @ApiOkResponse({ description: 'The rules, resolved at this listing’s region.' })
  async portfolioRules(
    @Param('businessId', ParseUUIDPipe) businessId: string,
  ): Promise<PortfolioRulesView> {
    return this.portfolio.rulesFor(businessId);
  }

  @Post('portfolio')
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('portfolio')
  @ApiOperation({
    summary: 'Add an album of past work.',
    description:
      "`@Requires('portfolio')` resolves the plan cell **and** TAX-4’s category rule, with this " +
      'listing’s categories put on the request by the class guard.',
  })
  @ApiOkResponse({ description: 'The album.' })
  async createAlbum(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @CurrentUser() principal: Principal,
    @Body() body: AlbumWriteDto,
  ): Promise<PortfolioAlbumView> {
    const { album, items } = await this.portfolio.create(businessId, albumOf(body), principal.id);
    return toAlbum(album, items);
  }

  /**
   * Declared **before** `portfolio/:albumId`, and a test asserts the order.
   *
   * Nest matches in declaration order, so a parameterised route declared first
   * swallows every literal beside it — `order` would arrive as an `albumId`
   * and fail the uuid pipe. The P54 rule.
   */
  @Put('portfolio/order')
  @RequiresPermission(MARKETING, SCOPE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Reorder the albums.',
    description: 'The whole order at once — a position is only meaningful beside its siblings.',
  })
  @ApiNoContentResponse()
  async reorderAlbums(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Body() body: ReorderDto,
  ): Promise<void> {
    await this.portfolio.reorder(businessId, body.ids);
  }

  @Put('portfolio/:albumId')
  @RequiresPermission(MARKETING, SCOPE)
  @Requires('portfolio')
  @ApiOperation({ summary: 'Edit an album.' })
  @ApiOkResponse({ description: 'The album.' })
  async updateAlbum(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('albumId', ParseUUIDPipe) albumId: string,
    @Body() body: AlbumWriteDto,
  ): Promise<PortfolioAlbumView> {
    await this.portfolio.assertBelongsTo(albumId, businessId);
    const { album, items } = await this.portfolio.update(albumId, albumOf(body));
    return toAlbum(album, items);
  }

  @Delete('portfolio/:albumId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequiresPermission(MARKETING, SCOPE)
  @ApiOperation({
    summary: 'Take an album down.',
    description: 'Never gated by a plan, for the reason removing a post is not.',
  })
  @ApiNoContentResponse()
  async removeAlbum(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Param('albumId', ParseUUIDPipe) albumId: string,
    @CurrentUser() principal: Principal,
  ): Promise<void> {
    await this.portfolio.assertBelongsTo(albumId, businessId);
    await this.portfolio.remove(albumId, null, principal.id);
  }
}

/** DTO → the service's write. Absent means "not given"; `null` means "cleared". */
function writeOf(body: PostWriteDto) {
  return {
    kind: body.kind,
    title: body.title,
    body: body.body ?? null,
    mediaIds: body.mediaIds ?? [],
    cta: body.cta ?? null,
    productId: body.productId ?? null,
    publishAt: body.publishAt == null ? null : new Date(body.publishAt),
    expiresAt: body.expiresAt == null ? null : new Date(body.expiresAt),
    promoteFollowers: body.promoteFollowers ?? false,
  };
}

function albumOf(body: AlbumWriteDto) {
  return {
    title: body.title,
    description: body.description ?? null,
    costMinMinor: body.costMinMinor ?? null,
    costMaxMinor: body.costMaxMinor ?? null,
    costCurrency: body.costCurrency ?? null,
    timelineDays: body.timelineDays ?? null,
    cta: body.cta ?? null,
    labels: body.labels ?? [],
    items: body.items.map((item) => ({
      mediaId: item.mediaId,
      role: item.role,
      caption: item.caption ?? null,
    })),
    publish: body.publish ?? false,
  };
}
