/**
 * The dashboard's permits — TASK-295 (`BIZ-12` D, PDD §8.15 D).
 *
 * Two controllers, one per level, each under the permission its subject
 * already uses:
 *
 * - `/businesses/:businessId/permits` — **seller permits** (FDA LTO, Mayor's
 *   permit), filed once for the listing: `permission.business.edit`, the key
 *   the listing's settings are drawn on.
 * - `/businesses/:businessId/products/:productId/permits` — **product
 *   certifications** (FDA CPR / CPN, NMIS, DTI PS/ICC, NTC) and the product
 *   editor's Permits section: `permission.product.manage`, the catalogue's key.
 *
 * No `@Requires()`: §29's matrix sells no tier of filing a permit — it is a
 * precondition of selling regulated goods, never a feature — and gating it on
 * a plan would lock a business out of publishing what it may already sell.
 * The permission is the gate (the requires sweep accepts it).
 *
 * Filing answers the permit `reviewing`; withdrawing answers it and how many
 * live products it stood behind went back to draft.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { PermitFileSchema, type PermitFile } from '@jeiger/contracts';

import { RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { BusinessProductParamDto, BusinessScopeParamDto } from './dto/product.dto.js';
import {
  BusinessPermitParamDto,
  BusinessProductPermitParamDto,
  FilePermitDto,
  PermitCancelResponse,
  PermitListResponse,
  PermitResponse,
  ProductPermitStateResponse,
} from './dto/product-permit.dto.js';
import { PermitEnforcementService } from './permit-enforcement.service.js';
import { PermitRejectedError, ProductPermitService } from './product-permit.service.js';

/**
 * The fields sent, as a plain object the `.strict()` schema can judge — never
 * the DTO instance (TASK-196) — or a 422 naming the box.
 */
export function permitFileOf(body: FilePermitDto): PermitFile {
  const parsed = PermitFileSchema.safeParse({
    permitKind: body.permitKind,
    number: body.number,
    expiresOn: body.expiresOn,
    proofMediaIds: [...body.proofMediaIds],
  });
  if (parsed.success) return parsed.data;
  throw new UnprocessableEntityException({
    message: 'Check the permit’s number, expiry date and proof files.',
    reason: 'permit_invalid',
    fieldErrors: parsed.error.issues.map((issue) => ({
      field: issue.path.map(String).join('.') || 'permit',
      code: 'permit_invalid',
      message: issue.message,
    })),
  });
}

/** Permit refusals to HTTP, by reason. */
export async function translatePermit<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PermitRejectedError) {
      if (error.reason === 'not_found') throw new NotFoundException(error.message);
      if (error.reason === 'decided' || error.reason === 'not_cancellable') {
        throw new ConflictException({ message: error.message, reason: error.reason });
      }
      if (
        error.reason === 'wrong_level' ||
        error.reason === 'not_listed' ||
        error.reason === 'invalid_proof'
      ) {
        throw new UnprocessableEntityException({
          message: error.message,
          reason: error.reason,
          fieldErrors: [
            { field: error.field ?? 'permit', code: error.reason, message: error.message },
          ],
        });
      }
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}

const EDIT = 'permission.business.edit';
const MANAGE = 'permission.product.manage';

@ApiTags('products')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/permits', version: '1' })
export class BusinessPermitsController {
  constructor(
    private readonly permits: ProductPermitService,
    private readonly enforcement: PermitEnforcementService,
  ) {}

  @Get()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'The business’s seller permits (FDA LTO, Mayor’s permit), newest first.',
  })
  @ApiOkResponse({ type: PermitListResponse })
  async list(@Param() params: BusinessScopeParamDto): Promise<PermitListResponse> {
    return { items: await this.permits.forBusiness(params.businessId) };
  }

  @Post()
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'File a seller permit, or replace the one of its kind still under review.',
    description: 'Lands `reviewing`. Proofs are `permit` media this business owns.',
  })
  @ApiCreatedResponse({ type: PermitResponse })
  @ApiNotFoundResponse({ description: 'No such business.' })
  @ApiUnprocessableEntityResponse({
    description: 'A product-level kind, or a proof that is not this business’s.',
  })
  async file(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessScopeParamDto,
    @Body() body: FilePermitDto,
  ): Promise<PermitResponse> {
    const input = permitFileOf(body);
    return translatePermit(async () =>
      this.permits.fileForBusiness(params.businessId, input, principal.id),
    );
  }

  @Delete(':permitId')
  @RequiresPermission(EDIT, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Withdraw a seller permit (`cancelled`).',
    description: 'Live products that needed it and now lack one go back to draft.',
  })
  @ApiOkResponse({ type: PermitCancelResponse })
  @ApiNotFoundResponse({ description: 'No such permit on this business.' })
  @ApiConflictResponse({ description: 'Already rejected or withdrawn.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessPermitParamDto,
  ): Promise<PermitCancelResponse> {
    return translatePermit(async () => {
      const before = await this.permits.cancel(
        'business',
        params.businessId,
        params.permitId,
        principal.id,
      );
      const unpublished = await this.enforcement.afterCancel(before);
      return { permit: await this.permits.read('business', params.permitId), unpublished };
    });
  }
}

@ApiTags('products')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/products/:productId/permits', version: '1' })
export class ProductPermitsController {
  constructor(
    private readonly permits: ProductPermitService,
    private readonly enforcement: PermitEnforcementService,
  ) {}

  @Get()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary:
      'The permits the product’s type lists, where it stands on each, and what blocks publishing.',
  })
  @ApiOkResponse({ type: ProductPermitStateResponse })
  @ApiNotFoundResponse({ description: 'No such product on this business.' })
  async state(@Param() params: BusinessProductParamDto): Promise<ProductPermitStateResponse> {
    return translatePermit(async () => this.permits.stateFor(params.businessId, params.productId));
  }

  @Post()
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'File a product certification, or replace the one of its kind still under review.',
    description: 'Only a kind the product’s type lists. Lands `reviewing`.',
  })
  @ApiCreatedResponse({ type: PermitResponse })
  @ApiNotFoundResponse({ description: 'No such product on this business.' })
  @ApiUnprocessableEntityResponse({
    description:
      'A seller kind, a kind the type does not list, or a proof that is not this business’s.',
  })
  async file(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessProductParamDto,
    @Body() body: FilePermitDto,
  ): Promise<PermitResponse> {
    const input = permitFileOf(body);
    return translatePermit(async () =>
      this.permits.fileForProduct(params.businessId, params.productId, input, principal.id),
    );
  }

  @Delete(':permitId')
  @RequiresPermission(MANAGE, { scopeParam: 'businessId' })
  @ApiOperation({
    summary: 'Withdraw a product certification (`cancelled`).',
    description: 'A live product that needed it goes back to draft.',
  })
  @ApiOkResponse({ type: PermitCancelResponse })
  @ApiNotFoundResponse({ description: 'No such permit on this product.' })
  @ApiConflictResponse({ description: 'Already rejected or withdrawn.' })
  async cancel(
    @CurrentUser() principal: Principal,
    @Param() params: BusinessProductPermitParamDto,
  ): Promise<PermitCancelResponse> {
    return translatePermit(async () => {
      const before = await this.permits.cancel(
        'product',
        params.businessId,
        params.permitId,
        principal.id,
        params.productId,
      );
      const unpublished = await this.enforcement.afterCancel(before);
      return { permit: await this.permits.read('product', params.permitId), unpublished };
    });
  }
}
