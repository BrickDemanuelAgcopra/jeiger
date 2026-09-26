/**
 * `/api/v1/admin/consumables` — feature map §28's "Consumables catalog,
 * package manager, pricing, expiration" and §40's Subscriptions ▸ Consumables
 * (P68 · `PAY-2`).
 *
 * **Every route carries `@AdminOnly()` *and* names its permission.** Reads take
 * `permission.plan.read` (the Read-only Auditor holds it), writes take
 * `permission.plan.edit`: a pack is priced beside the plan builder that grants
 * the weekly allowance, and a consumable's price is the same kind of decision
 * as a plan's — the split `AdminCouponsController` makes and for the reason it
 * gives.
 *
 * **What is not here.** No delete (a SKU somebody bought stays explicable —
 * switch it off), no edit of kind or quantity (a different pack is a new
 * code), no per-account wallet view and no manual credit: feature map §28
 * names neither, and a console that could mint credits is a decision no
 * document has taken (PRD §12 q397).
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { boostAllowedFor } from '@jeiger/contracts';

import { ValidationFailedException } from '../../../common/exceptions/validation-failed.exception.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { ConsumableCatalogError, ConsumableCatalogService } from './consumable-catalog.service.js';
import {
  ConsumableSkuIdParamDto,
  ConsumableSkuListResponse,
  ConsumableSkuResponse,
  CreateConsumableSkuDto,
  SetConsumablePricesDto,
  UpdateConsumableSkuDto,
} from './wallet.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/consumables', version: '1' })
export class AdminConsumablesController {
  constructor(private readonly catalog: ConsumableCatalogService) {}

  @Get('skus')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({ summary: 'Every consumable pack, on sale or not, with its regional prices.' })
  @ApiOkResponse({ type: ConsumableSkuListResponse })
  async list(): Promise<ConsumableSkuListResponse> {
    return { items: await this.catalog.list() };
  }

  @Post('skus')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Create a pack.',
    description:
      'Created **off sale**: price it with `PUT …/prices`, then switch it on with `PATCH`. Kind and ' +
      'quantity never change afterwards — a different pack is a new code.',
  })
  @ApiCreatedResponse({ type: ConsumableSkuResponse })
  @ApiConflictResponse({ description: 'A pack with that code exists.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateConsumableSkuDto,
  ): Promise<ConsumableSkuResponse> {
    // TASK-092g · the two rules a decorator cannot state: only a Spotlight is a
    // boost, and a multiplier of 1 boosts nothing.
    const boost = body.boost ?? null;
    if (boost !== null && !boostAllowedFor(body.kind)) {
      throw new ValidationFailedException([
        {
          path: 'boost',
          code: 'boost_kind',
          message: 'Only a Spotlight pack carries boost terms.',
        },
      ]);
    }
    if (boost !== null && boost.multiplier <= 1) {
      throw new ValidationFailedException([
        {
          path: 'boost.multiplier',
          code: 'boost_multiplier',
          message: 'A boost multiplies by more than 1.',
        },
      ]);
    }
    try {
      return await this.catalog.create(
        {
          code: body.code,
          kind: body.kind,
          quantity: body.quantity,
          expiryDays: body.expiryDays,
          storeProducts: { ...body.storeProducts },
          boost: boost === null ? null : { minutes: boost.minutes, multiplier: boost.multiplier },
        },
        principal.id,
      );
    } catch (error) {
      throw mapCatalogError(error);
    }
  }

  @Patch('skus/:id')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary:
      'Put a pack on or off sale, change the expiry of future purchases, or map store products.',
  })
  @ApiOkResponse({ type: ConsumableSkuResponse })
  @ApiNotFoundResponse({ description: 'No such pack.' })
  @ApiBadRequestResponse({ description: 'Nothing to change.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: ConsumableSkuIdParamDto,
    @Body() body: UpdateConsumableSkuDto,
  ): Promise<ConsumableSkuResponse> {
    if (
      body.active === undefined &&
      body.expiryDays === undefined &&
      body.storeProducts === undefined
    ) {
      throw new BadRequestException('Nothing to change.');
    }
    try {
      return await this.catalog.update(
        params.id,
        {
          ...(body.active === undefined ? {} : { active: body.active }),
          ...(body.expiryDays === undefined ? {} : { expiryDays: body.expiryDays }),
          ...(body.storeProducts === undefined ? {} : { storeProducts: { ...body.storeProducts } }),
        },
        principal.id,
      );
    } catch (error) {
      throw mapCatalogError(error);
    }
  }

  @Put('skus/:id/prices')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Replace a pack’s regional prices.',
    description:
      'One row per country plus at most one global row (`country: null`). A buyer is quoted their ' +
      'country’s row, else the global row; with neither, the pack is not sold to them.',
  })
  @ApiOkResponse({ type: ConsumableSkuResponse })
  @ApiNotFoundResponse({ description: 'No such pack.' })
  @ApiBadRequestResponse({ description: 'A country named twice, or two global prices.' })
  async setPrices(
    @CurrentUser() principal: Principal,
    @Param() params: ConsumableSkuIdParamDto,
    @Body() body: SetConsumablePricesDto,
  ): Promise<ConsumableSkuResponse> {
    const keys = body.prices.map((price) => price.country ?? '*');
    if (new Set(keys).size !== keys.length) {
      throw new BadRequestException('One price per country, and at most one global price.');
    }
    try {
      return await this.catalog.setPrices(params.id, body.prices, principal.id);
    } catch (error) {
      throw mapCatalogError(error);
    }
  }
}

export function mapCatalogError(error: unknown): unknown {
  if (!(error instanceof ConsumableCatalogError)) return error;
  return error.reason === 'code_taken'
    ? new ConflictException(error.message)
    : new NotFoundException(error.message);
}
