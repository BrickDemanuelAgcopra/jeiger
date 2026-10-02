/**
 * `/api/v1/me/virtual-goods` and `/api/v1/me/coins` — the RPS economy for
 * the person playing (P102a · `RPS-8`; feature map §13 "Buy/earn/equip").
 *
 * | Route | Gate |
 * |---|---|
 * | `GET /me/virtual-goods` | `@Requires('rps.cosmetics')` — off, the economy does not exist for you |
 * | `GET /me/coins/ledger` | `@Requires('rps.cosmetics')` |
 * | `POST /me/virtual-goods/purchases` | `@Requires('rps.cosmetics')`, `Idempotency-Key`, the age gate |
 * | `POST /me/virtual-goods/gifts` | the same, and the recipient's flag and age |
 * | `PUT /me/virtual-goods/equipped` | `@Requires('rps.cosmetics')`, the age gate |
 *
 * There is no route that names a coin recipient: coins never move between
 * people (PDD §9.4).
 */

import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Post,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  VirtualGoodEquipRequestSchema,
  type CoinLedgerPage,
  type MeVirtualGoods,
  type VirtualGoodAcquisition,
} from '@jeiger/contracts';

import { RequiresIdempotencyKey } from '../../../infra/idempotency/idempotency.decorator.js';
import { Requires } from '../../entitlement/can/requires.decorator.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CoinLedgerQueryDto,
  VirtualGoodEquipDto,
  VirtualGoodGiftDto,
  VirtualGoodPurchaseDto,
  sentFields,
} from './virtual-goods.dto.js';
import {
  VirtualGoodsRefusedError,
  VirtualGoodsService,
  type EconomyContext,
} from './virtual-goods.service.js';

/** The Express request fields read here (the `commerce-context.ts` shape). */
interface EconomyRequest {
  geo?: { country?: string };
  headers?: Record<string, string | string[] | undefined>;
}

export function economyContextOf(request: EconomyRequest): EconomyContext {
  const country = request.geo?.country;
  return { region: typeof country === 'string' && country.length === 2 ? country : undefined };
}

function idempotencyKeyOf(request: EconomyRequest): string {
  const header = request.headers?.['idempotency-key'];
  const value = Array.isArray(header) ? header[0] : header;
  // `@RequiresIdempotencyKey()` has already refused a request without one.
  if (typeof value !== 'string' || value.length === 0) {
    throw new BadRequestException({ reason: 'idempotency_key_required' });
  }
  return value;
}

/** This module's refusals as HTTP. */
export function asEconomyHttp(error: unknown): unknown {
  if (!(error instanceof VirtualGoodsRefusedError)) return error;
  const body = {
    message: error.message,
    reason: error.reason,
    ...(error.violations.length > 0 ? { violations: error.violations } : {}),
  };
  switch (error.reason) {
    case 'unknown_item':
      return new NotFoundException(body);
    case 'age':
    case 'age_unknown':
      return new ForbiddenException(body);
    default:
      return new UnprocessableEntityException(body);
  }
}

export async function answerEconomy<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw asEconomyHttp(error);
  }
}

@ApiTags('games')
@ApiBearerAuth()
@Controller({ path: 'me/virtual-goods', version: '1' })
export class VirtualGoodsController {
  constructor(private readonly goods: VirtualGoodsService) {}

  @Get()
  @Requires('rps.cosmetics')
  @ApiOperation({
    summary: 'Your coins, the catalogue, what you own and what you have equipped (RPS-8).',
    description:
      'Cosmetics only — no cash value, no cash-out, no transfer. `eligibility` says whether the age gate lets you ' +
      'take part; the catalogue is shown either way.',
  })
  @ApiOkResponse({ description: '`MeVirtualGoods`.' })
  async view(
    @CurrentUser() principal: Principal,
    @Req() request: EconomyRequest,
  ): Promise<MeVirtualGoods> {
    return answerEconomy(() => this.goods.view(principal.id, economyContextOf(request)));
  }

  @Post('purchases')
  @Requires('rps.cosmetics')
  @RequiresIdempotencyKey()
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Buy an item with coins.',
    description:
      '`insufficient_coins`, `not_for_sale`, `already_owned`, `compliance` (422); `age`/`age_unknown` (403); ' +
      '`unknown_item` (404).',
  })
  @ApiCreatedResponse({
    description:
      '`VirtualGoodAcquisition`: the item, its owner, the coins spent and the balance left.',
  })
  async purchase(
    @CurrentUser() principal: Principal,
    @Req() request: EconomyRequest,
    @Body() body: VirtualGoodPurchaseDto,
  ): Promise<VirtualGoodAcquisition> {
    return answerEconomy(() =>
      this.goods.purchase({
        userId: principal.id,
        itemId: body.itemId,
        idempotencyKey: idempotencyKeyOf(request),
        context: economyContextOf(request),
      }),
    );
  }

  @Post('gifts')
  @Requires('rps.cosmetics')
  @RequiresIdempotencyKey()
  @HttpCode(HttpStatus.CREATED)
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({
    summary: 'Buy an item for somebody else — the one transfer there is (a cosmetic, never coins).',
    description:
      '`recipient_ineligible` (422) whatever the reason the recipient cannot receive it; `self_gift`, ' +
      '`already_owned`, `insufficient_coins` (422).',
  })
  @ApiCreatedResponse({ description: '`VirtualGoodAcquisition`, owned by the recipient.' })
  async gift(
    @CurrentUser() principal: Principal,
    @Req() request: EconomyRequest,
    @Body() body: VirtualGoodGiftDto,
  ): Promise<VirtualGoodAcquisition> {
    return answerEconomy(() =>
      this.goods.gift({
        senderId: principal.id,
        recipientUserId: body.recipientUserId,
        itemId: body.itemId,
        idempotencyKey: idempotencyKeyOf(request),
        context: economyContextOf(request),
      }),
    );
  }

  @Put('equipped')
  @Requires('rps.cosmetics')
  @ApiOperation({
    summary: 'Equip or unequip items, by slot.',
    description:
      'An absent slot is left alone and `null` unequips. The room reads what you have equipped when you join ' +
      'a match. `not_owned`, `wrong_slot` (422).',
  })
  @ApiOkResponse({ description: '`MeVirtualGoods` after the change.' })
  async equip(
    @CurrentUser() principal: Principal,
    @Req() request: EconomyRequest,
    @Body() body: VirtualGoodEquipDto,
  ): Promise<MeVirtualGoods> {
    const parsed = VirtualGoodEquipRequestSchema.safeParse(sentFields(body));
    if (!parsed.success) throw new BadRequestException({ reason: 'invalid_request' });
    return answerEconomy(() =>
      this.goods.equip({
        userId: principal.id,
        request: parsed.data,
        context: economyContextOf(request),
      }),
    );
  }
}

@ApiTags('games')
@ApiBearerAuth()
@Controller({ path: 'me/coins', version: '1' })
export class CoinLedgerController {
  constructor(private readonly goods: VirtualGoodsService) {}

  @Get('ledger')
  @Requires('rps.cosmetics')
  @ApiOperation({ summary: 'Your coin history, newest first. Every row is permanent.' })
  @ApiOkResponse({ description: '`CoinLedgerPage`.' })
  async ledger(
    @CurrentUser() principal: Principal,
    @Query() query: CoinLedgerQueryDto,
  ): Promise<CoinLedgerPage> {
    return this.goods.ledger(principal.id, query.before ?? null, query.limit ?? 25);
  }
}
