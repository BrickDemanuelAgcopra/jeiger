/**
 * `/admin/products` — feature map §40's *Businesses ├ … ├ Products*, and §6's
 * "Product catalog moderation, image policies".
 *
 * **Every route carries `@AdminOnly()` *and* names a permission**, which is the
 * rule `admin-routes.e2e.test.ts` sweeps the shipped router for. Reads take
 * `permission.business.read` — non-mutating, so the Read-only Auditor holds it
 * by derivation — and the decision takes `permission.business.verify`, which it
 * does not. `@AdminOnly()` alone is sixteen roles wide and would put the
 * catalogue queue in front of the Advertising console.
 *
 * **No new permission key.** §40 files Products under the Businesses console,
 * and P20 widened those two descriptions rather than inventing a third key —
 * a second key would be a second role nobody named, the argument
 * `permission.business.verify` already records about the claim and duplicate
 * queues.
 *
 * **The decision is audited inside its own transaction.** `admin_audit` and the
 * status change it describes have to commit or roll back together; a controller
 * that wrote the audit row afterwards would produce a record of a change that
 * failed.
 *
 * ## What "image policies" means here, and where it lives
 *
 * Feature map §6 puts "image policies" in this column beside product
 * moderation, and they are already `config` rows an administrator edits through
 * `/admin/config`: `media.max_images_per_entity`, `upload.allowed_image_mime_types`,
 * `upload.max_image_bytes`, `upload.max_image_pixels` and
 * `moderation.media_review_required`. A second editor here would be the same
 * settings in two places. What is genuinely product-specific —
 * `product.review_required`, `product.url_policy` — is a `config` row too. The
 * queue below is the part that needed building.
 */

import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { PRODUCT_AUDIT_ACTIONS, PRODUCT_ENTITY_TYPES } from './product.constants.js';
import {
  DecideProductDto,
  ProductListQueryDto,
  ProductPageResponse,
  ProductParamDto,
  ProductResponse,
} from './dto/product.dto.js';
import { ProductService } from './product.service.js';
import { toProductResponse } from './product.presenter.js';
import { translate } from './products.controller.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/products', version: '1' })
export class AdminProductsController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly products: ProductService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The catalogue, across every business.
   *
   * `?status=pending` is the moderation queue; the unfiltered list is §40's
   * "all products", which is what an investigation starts from.
   */
  @Get()
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'Every product, filterable by status — `pending` is the queue.' })
  @ApiOkResponse({ type: ProductPageResponse })
  async list(@Query() query: ProductListQueryDto): Promise<ProductPageResponse> {
    const { items, total } = await this.products.list({
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.businessId === undefined ? {} : { businessId: query.businessId }),
      ...(query.categoryId === undefined ? {} : { categoryId: query.categoryId }),
      ...(query.featured === undefined ? {} : { featured: query.featured }),
      ...(query.q === undefined ? {} : { query: query.q }),
      limit: query.limit ?? 20,
      offset: query.offset ?? 0,
    });

    return { items: items.map(toProductResponse), total };
  }

  @Get(':productId')
  @RequiresPermission('permission.business.read')
  @ApiOperation({ summary: 'One product, in any status.' })
  @ApiOkResponse({ type: ProductResponse })
  async get(@Param() params: ProductParamDto): Promise<ProductResponse> {
    return translate(async () => toProductResponse(await this.products.get(params.productId)));
  }

  /**
   * Approve or reject a product.
   *
   * A rejection carries a note, which the owner sees on their own dashboard —
   * a queue that refuses things without saying why produces a support ticket
   * per decision. The note is stored on the row rather than only in
   * `admin_audit`, because the audit trail is for auditors and this is for the
   * person who has to fix the product.
   */
  @Patch(':productId')
  @RequiresPermission('permission.business.verify')
  @ApiOperation({ summary: 'Decide a product in the moderation queue.' })
  @ApiOkResponse({ type: ProductResponse })
  async decide(
    @CurrentUser() principal: Principal,
    @Param() params: ProductParamDto,
    @Body() body: DecideProductDto,
  ): Promise<ProductResponse> {
    return translate(async () => {
      const before = await this.products.get(params.productId);

      const updated = await this.dataSource.transaction(async (manager) => {
        const row = await this.products.setStatus(params.productId, body.status, principal.id, {
          byAdmin: true,
          note: body.status === 'rejected' ? (body.note ?? null) : null,
          manager,
        });

        await this.audit.record(
          {
            actorId: principal.id,
            action: PRODUCT_AUDIT_ACTIONS.moderationDecide,
            entityType: PRODUCT_ENTITY_TYPES.product,
            entityId: params.productId,
            before: { status: before.status, featured: before.featured },
            after: { status: row.status, featured: row.featured, note: row.moderationNote },
          },
          manager,
        );

        return row;
      });

      return toProductResponse(updated);
    });
  }
}
