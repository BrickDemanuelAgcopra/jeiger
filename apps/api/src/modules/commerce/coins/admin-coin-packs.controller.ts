/**
 * `/api/v1/admin/coin-packs` — the coin-pack catalogue (P102b · `RPS-8`,
 * `MON-1`; feature map §40 Monetization ▸ Virtual Goods; console: TASK-102d).
 *
 * The consumables console's permissions (`permission.plan.read` /
 * `permission.plan.edit`): what money buys is a pricing decision, the same one
 * a consumable pack is. A pack is created off sale, priced, then switched on;
 * its code and coins never change. Every write is audited.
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
  UnprocessableEntityException,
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
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { SetConsumablePricesDto } from '../wallet/wallet.dto.js';
import { CoinPackCatalogError, CoinPackCatalogService } from './coin-pack-catalog.service.js';
import {
  CoinPackIdParamDto,
  CoinPackListResponse,
  CoinPackResponse,
  CoinPackSalesListResponse,
  CreateCoinPackDto,
  UpdateCoinPackDto,
} from './coins.dto.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/coin-packs', version: '1' })
export class AdminCoinPacksController {
  constructor(private readonly catalog: CoinPackCatalogService) {}

  @Get()
  @RequiresPermission('permission.plan.read')
  @ApiOperation({ summary: 'Every coin pack, on sale or not, with its regional prices.' })
  @ApiOkResponse({ type: CoinPackListResponse })
  async list(): Promise<CoinPackListResponse> {
    return { items: await this.catalog.list() };
  }

  @Get('sales')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'What each pack has sold, and what refunds, disputes and store revocations took back.',
    description:
      'Totals per pack, never a buyer. `coinsUnrecovered` is what a reversal was owed but could not ' +
      'take because the coins were already spent (PRD §12 q1020). A pack nobody bought is absent.',
  })
  @ApiOkResponse({ type: CoinPackSalesListResponse })
  async sales(): Promise<CoinPackSalesListResponse> {
    return { items: await this.catalog.sales() };
  }

  @Post()
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Create a coin pack.',
    description:
      'Created **off sale**: price it with `PUT …/prices`, then switch it on with `PATCH`. The code and ' +
      'the coins never change. A code that names money or chance is refused (`compliance`), and so is a ' +
      'store product a plan, a consumable pack or another coin pack already maps (`product_taken`).',
  })
  @ApiCreatedResponse({ type: CoinPackResponse })
  @ApiConflictResponse({ description: 'The code, or a store product, is taken.' })
  @ApiUnprocessableEntityResponse({ description: 'The compliance guard refused the code.' })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateCoinPackDto,
  ): Promise<CoinPackResponse> {
    try {
      return await this.catalog.create(
        { code: body.code, coins: body.coins, storeProducts: { ...body.storeProducts } },
        principal.id,
      );
    } catch (error) {
      throw mapCoinPackError(error);
    }
  }

  @Patch(':id')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({ summary: 'Put a pack on or off sale, or map its store products.' })
  @ApiOkResponse({ type: CoinPackResponse })
  @ApiNotFoundResponse({ description: 'No such pack.' })
  @ApiConflictResponse({ description: 'A store product is taken.' })
  @ApiBadRequestResponse({ description: 'Nothing to change.' })
  async update(
    @CurrentUser() principal: Principal,
    @Param() params: CoinPackIdParamDto,
    @Body() body: UpdateCoinPackDto,
  ): Promise<CoinPackResponse> {
    if (body.active === undefined && body.storeProducts === undefined) {
      throw new BadRequestException('Nothing to change.');
    }
    try {
      return await this.catalog.update(
        params.id,
        {
          ...(body.active === undefined ? {} : { active: body.active }),
          ...(body.storeProducts === undefined ? {} : { storeProducts: { ...body.storeProducts } }),
        },
        principal.id,
      );
    } catch (error) {
      throw mapCoinPackError(error);
    }
  }

  @Put(':id/prices')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Replace a pack’s regional prices.',
    description:
      'One row per country plus at most one global row (`country: null`). A buyer is quoted their ' +
      'country’s row, else the global row; with neither, the pack is not sold to them.',
  })
  @ApiOkResponse({ type: CoinPackResponse })
  @ApiNotFoundResponse({ description: 'No such pack.' })
  @ApiBadRequestResponse({ description: 'A country named twice, or two global prices.' })
  async setPrices(
    @CurrentUser() principal: Principal,
    @Param() params: CoinPackIdParamDto,
    @Body() body: SetConsumablePricesDto,
  ): Promise<CoinPackResponse> {
    const keys = body.prices.map((price) => price.country ?? '*');
    if (new Set(keys).size !== keys.length) {
      throw new BadRequestException('One price per country, and at most one global price.');
    }
    try {
      return await this.catalog.setPrices(params.id, body.prices, principal.id);
    } catch (error) {
      throw mapCoinPackError(error);
    }
  }
}

export function mapCoinPackError(error: unknown): unknown {
  if (!(error instanceof CoinPackCatalogError)) return error;
  const body = {
    message: error.message,
    reason: error.reason,
    ...(error.violations.length > 0 ? { violations: error.violations } : {}),
  };
  switch (error.reason) {
    case 'not_found':
      return new NotFoundException(body);
    case 'compliance':
      return new UnprocessableEntityException(body);
    default:
      return new ConflictException(body);
  }
}
