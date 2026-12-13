/**
 * `/businesses/:businessId/products/**` — the dashboard's catalogue (`BIZ-3`).
 *
 * ## Two gates, answering different questions
 *
 * `@RequiresPermission('permission.product.manage', { scopeParam: 'businessId' })`
 * asks **may this person manage this business's catalogue** — a business role at
 * this scope, so Marketing at one shop cannot touch another's. It is
 * deliberately *not* `permission.business.edit`: feature map §38's ladder gives
 * Marketing the product catalogue without giving it the listing, and collapsing
 * the two would hand every product editor the opening hours.
 *
 * `@Requires('masonry.featured.buy')` asks **is this capability available here
 * at all** — PDD §6's six steps — and it is on exactly one route.
 *
 * ## Featuring and un-featuring are two routes on purpose
 *
 * `PUT …/featured` carries both gates; `DELETE …/featured` carries only the
 * permission. A business whose plan lapsed, or whose placement a Trust & Safety
 * action revoked, must still be able to take its own product out of the pool —
 * and a single `PATCH { featured }` behind `@Requires` could not, because the
 * guard would refuse the request that removes the thing it is guarding.
 *
 * The **ceiling** comes from `@Entitlement()`: the decision `RequiresGuard`
 * already resolved, so the handler reads `entitlement.limit` instead of
 * resolving the capability a second time. `null` is an unmetered grant.
 *
 * ## `@WithBusinessCategoryContext()` is at the class, and has to be
 *
 * Nest runs guards **global → controller → route**, and `@Requires()` attaches
 * `RequiresGuard` at the route. The guard that writes `request.categoryIds` —
 * PDD §6 step 3's input — must therefore be declared at the class to be
 * guaranteed to run first. Moving it to a method silently stops every
 * category-gated write being gated on category, and no test would fail.
 *
 * ## `DELETE` archives
 *
 * An event's Theme, a gift and a wishlist all point at the row. The catalogue
 * has no destructive delete; the row goes only when its business does.
 */

import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { Decision } from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { Entitlement } from '../../entitlement/can/entitlement.decorator.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { WithBusinessCategoryContext } from '../category-context.guard.js';
import {
  BusinessProductParamDto,
  BusinessScopeParamDto,
  CreateProductDto,
  ProductListQueryDto,
  ProductPageResponse,
  ProductResponse,
  ProductStatsResponse,
  SetProductStatusDto,
  UpdateProductDto,
} from './dto/product.dto.js';
import { ProductTypeService } from './product-type.service.js';
import { ProductVariantService } from './product-variant.service.js';
import { ProductService } from './product.service.js';
import { toProductResponse } from './product.presenter.js';
import { translate } from './products.controller.js';

/** The permission every route on this controller is scoped by. */
const MANAGE = 'permission.product.manage';

@ApiTags('products')
@ApiBearerAuth()
@WithBusinessCategoryContext()
@Controller({ path: 'businesses/:businessId/products', version: '1' })
export class BusinessProductsController {
  constructor(
    private readonly products: ProductService,
    /** TASK-292 · the type and specifications on a single read; absent in a hand-built test. */
    @Optional() private readonly types?: ProductTypeService,
    /** TASK-294 · the variant axes and combinations on a single read; absent in a hand-built test. */
    @Optional() private readonly variants?: ProductVariantService,
  ) {}

  /**
   * A single product's read gains its type and answered specifications
   * (TASK-292) and its variant axes and combinations (TASK-294).
   */
  private async withSpecs(response: ProductResponse): Promise<ProductResponse> {
    const [specs, variants] = await Promise.all([
      this.types?.specsFor(response.id) ?? Promise.resolve({}),
      this.variants?.variantsFor(response.id) ?? Promise.resolve({}),
    ]);
    return { ...response, ...specs, ...variants };
  }

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'The business’s catalogue, in every status.' })
  @ApiOkResponse({ type: ProductPageResponse })
  async list(
    @Param() params: BusinessScopeParamDto,
    @Query() query: ProductListQueryDto,
  ): Promise<ProductPageResponse> {
    const { items, total } = await this.products.list({
      businessId: params.businessId,
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.featured === undefined ? {} : { featured: query.featured }),
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
      ...(query.q === undefined ? {} : { query: query.q }),
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });

    return { items: items.map(toProductResponse), total };
  }

  @Post()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Add a product.',
    description:
      'Lands `draft`, or `pending` when `product.review_required` is on. The price is integer ' +
      'minor units — a fractional value is a 400, never a rounded row.',
  })
  @ApiCreatedResponse({ type: ProductResponse })
  async create(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessScopeParamDto,
    @Body() body: CreateProductDto,
  ): Promise<ProductResponse> {
    return translate(async () =>
      this.withSpecs(
        toProductResponse(
          await this.products.create(params.businessId, body as never, principal.id),
        ),
      ),
    );
  }

  @Get(':productId')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'One product as its owner sees it, live or not.' })
  @ApiOkResponse({ type: ProductResponse })
  async get(@Param() params: BusinessProductParamDto): Promise<ProductResponse> {
    return translate(async () =>
      this.withSpecs(toProductResponse(await this.products.get(params.productId))),
    );
  }

  /** `HOME-6`'s per-product numbers, for the dashboard's charts. */
  @Get(':productId/stats')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Likes, wishlists, ratings, gifts, events, shares and visits.' })
  @ApiOkResponse({ type: ProductStatsResponse })
  async stats(@Param() params: BusinessProductParamDto): Promise<ProductStatsResponse> {
    return translate(async () => {
      await this.products.get(params.productId);
      return this.products.statsFor(params.productId);
    });
  }

  /**
   * Edit a product.
   *
   * **No `featured` and no `status`** — both have their own routes, and
   * `UpdateProductDto` is validated with `forbidNonWhitelisted`, so a client
   * that sends either gets a 400 rather than a silent drop.
   */
  @Patch(':productId')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Edit a product. Featuring and moderation have their own routes.' })
  @ApiOkResponse({ type: ProductResponse })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessProductParamDto,
    @Body() body: UpdateProductDto,
  ): Promise<ProductResponse> {
    return translate(async () =>
      this.withSpecs(
        toProductResponse(
          await this.products.update(params.productId, body as never, principal.id),
        ),
      ),
    );
  }

  /**
   * Publish or unpublish, within what a dashboard may decide.
   *
   * `pending` and `rejected` are absent from `SetProductStatusDto`: they are a
   * moderator's, and a business that could set its own product `active` while
   * `product.review_required` is on would be walking past the queue. The service
   * re-applies the posture on every write, so `active` here becomes `pending`
   * when review is required.
   */
  @Put(':productId/status')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Move a product between draft, live and archived.' })
  @ApiOkResponse({ type: ProductResponse })
  async setStatus(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessProductParamDto,
    @Body() body: SetProductStatusDto,
  ): Promise<ProductResponse> {
    return translate(async () =>
      toProductResponse(await this.products.setStatus(params.productId, body.status, principal.id)),
    );
  }

  /**
   * Buy a masonry placement (`masonry.featured.buy`, feature map §6).
   *
   * The ceiling is the plan's, read off the decision the guard already made.
   * Over it, the service refuses with `plan` — the same reason and the same
   * shape a `@Requires` denial has, so a client renders one upgrade prompt.
   */
  @Put(':productId/featured')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @Requires('masonry.featured.buy')
  @ApiOperation({
    summary: 'Feature a product in the masonry.',
    description:
      'The plan decides how many a business may feature at once. Only a live product can be ' +
      'featured, which the database enforces as well.',
  })
  @ApiOkResponse({ type: ProductResponse })
  @ApiForbiddenResponse({ description: 'The plan’s featured limit is already used.' })
  async feature(
    @CurrentUser() principal: Principal,
    @Entitlement() decision: Decision,
    @Param() params: BusinessProductParamDto,
  ): Promise<ProductResponse> {
    // `decision` is an allow — the guard refused the request otherwise — so the
    // limit is whatever the plan resolved, or `null` for an unmetered grant.
    const limit = decision.allowed ? (decision.entitlement?.limit ?? null) : null;

    return translate(async () =>
      toProductResponse(
        await this.products.setFeatured(params.productId, true, limit, principal.id),
      ),
    );
  }

  /**
   * Release a placement.
   *
   * **No `@Requires()`, deliberately** — see the header. A business whose plan
   * lapsed must still be able to take its own product out of the pool.
   */
  @Delete(':productId/featured')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({ summary: 'Take a product out of the featured pool.' })
  @ApiOkResponse({ type: ProductResponse })
  async unfeature(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessProductParamDto,
  ): Promise<ProductResponse> {
    return translate(async () =>
      toProductResponse(
        await this.products.setFeatured(params.productId, false, null, principal.id),
      ),
    );
  }

  /**
   * Retire a product.
   *
   * Archives rather than deletes — an event's Theme, a gift and a wishlist all
   * point at the row.
   */
  @Delete(':productId')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Archive a product. Nothing is deleted.' })
  @ApiNoContentResponse({ description: 'Archived. The row is kept so its orders keep resolving.' })
  async archive(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessProductParamDto,
  ): Promise<void> {
    await translate(async () =>
      this.products.setStatus(params.productId, 'archived', principal.id),
    );
  }
}
