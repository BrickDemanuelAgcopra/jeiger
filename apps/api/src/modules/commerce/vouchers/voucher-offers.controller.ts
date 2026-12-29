/**
 * Voucher offers: a business's own, and the platform's review (TASK-338 ·
 * `PAY-4`, PRD §12 q1517).
 *
 * | Route | Gate |
 * | --- | --- |
 * | `GET /businesses/:id/voucher-offers` | `permission.business.edit` at the listing |
 * | `POST`, `PUT …/:offerId`, `POST …/:offerId/status` | the same |
 * | `GET /admin/voucher-offers`, `POST …/:offerId/decision`, `…/status` | `@AdminOnly()` + `permission.finance.manage` |
 *
 * **No `@Requires()`**: feature map §29 sells no tier of vouchers. The switch
 * is `voucher.rules`, asked in the service at every act that begins a sale;
 * with it unset a write answers 409 `not_open`.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import {
  VoucherOfferDecisionSchema,
  VoucherOfferWriteSchema,
  type VoucherOffer,
  type VoucherOfferList,
  type VoucherOfferWrite,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { VoucherOfferService, VoucherRejectedError } from './voucher-offer.service.js';
import {
  AdminVoucherOfferMoveDto,
  AdminVoucherOfferParamDto,
  AdminVoucherOfferQueryDto,
  VoucherBusinessParamDto,
  VoucherOfferDecisionDto,
  VoucherOfferMoveDto,
  VoucherOfferParamDto,
  VoucherOfferWriteDto,
} from './voucher.dto.js';

const EDIT = 'permission.business.edit';
const AT_BUSINESS = { scopeParam: 'businessId' } as const;
const FINANCE = 'permission.finance.manage';

export async function answerVoucher<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof VoucherRejectedError)) throw error;
    const body = { message: error.message, reason: error.reason, fieldErrors: error.fieldErrors };
    switch (error.reason) {
      case 'not_found':
        throw new NotFoundException(body);
      case 'invalid':
        throw new BadRequestException(body);
      default:
        throw new ConflictException(body);
    }
  }
}

function termsOf(body: VoucherOfferWriteDto): VoucherOfferWrite {
  const parsed = VoucherOfferWriteSchema.safeParse({
    kind: body.kind,
    title: body.title,
    finePrint: body.finePrint,
    paidMinor: body.paidMinor,
    faceMinor: body.faceMinor,
    currency: body.currency,
    promoEndsAt: body.promoEndsAt ?? null,
    quantityCap: body.quantityCap ?? null,
  });
  if (!parsed.success) {
    throw new BadRequestException({
      message: parsed.error.issues[0]?.message ?? 'The offer is not valid.',
      fieldErrors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

@ApiTags('vouchers')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/voucher-offers', version: '1' })
export class BusinessVoucherOffersController {
  constructor(private readonly offers: VoucherOfferService) {}

  @Get()
  @RequiresPermission(EDIT, AT_BUSINESS)
  @ApiOperation({
    summary: 'This business’s voucher offers, and the limits they are held to.',
    description: '`rules` is null while vouchers are closed.',
  })
  @ApiOkResponse({ description: '`VoucherOfferList`.' })
  list(@Param() params: VoucherBusinessParamDto): Promise<VoucherOfferList> {
    return answerVoucher(() => this.offers.listFor(params.businessId));
  }

  @Post()
  @RequiresPermission(EDIT, AT_BUSINESS)
  @ApiOperation({ summary: 'Write a new offer, as a draft.' })
  @ApiCreatedResponse({ description: 'The offer.' })
  @ApiConflictResponse({ description: 'Vouchers are not available yet.' })
  create(
    @Param() params: VoucherBusinessParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: VoucherOfferWriteDto,
  ): Promise<VoucherOffer> {
    const write = termsOf(body);
    return answerVoucher(() => this.offers.create(params.businessId, write, principal.id));
  }

  @Put(':offerId')
  @RequiresPermission(EDIT, AT_BUSINESS)
  @ApiOperation({ summary: 'Rewrite a draft or a rejected offer.' })
  @ApiOkResponse({ description: 'The offer.' })
  @ApiConflictResponse({ description: 'A submitted offer is sold as reviewed.' })
  rewrite(
    @Param() params: VoucherOfferParamDto,
    @Body() body: VoucherOfferWriteDto,
  ): Promise<VoucherOffer> {
    const write = termsOf(body);
    return answerVoucher(() => this.offers.rewrite(params.businessId, params.offerId, write));
  }

  @Post(':offerId/status')
  @RequiresPermission(EDIT, AT_BUSINESS)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Submit an offer for review, withdraw it, pause it, resume it or end it.',
    description:
      'Going on sale is the platform’s decision; `approved` here only resumes a paused offer.',
  })
  @ApiOkResponse({ description: 'The offer.' })
  @ApiConflictResponse({ description: 'Not a move this offer can make.' })
  move(
    @Param() params: VoucherOfferParamDto,
    @Body() body: VoucherOfferMoveDto,
  ): Promise<VoucherOffer> {
    return answerVoucher(() => this.offers.move(params.businessId, params.offerId, body.status));
  }
}

@ApiTags('admin-vouchers')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/voucher-offers', version: '1' })
export class AdminVoucherOffersController {
  constructor(private readonly offers: VoucherOfferService) {}

  @Get()
  @RequiresPermission(FINANCE)
  @ApiOperation({ summary: 'Offers by status; the review queue by default, oldest first.' })
  @ApiOkResponse({ description: '`{ items: VoucherOffer[] }`.' })
  async queue(@Query() query: AdminVoucherOfferQueryDto): Promise<{ items: VoucherOffer[] }> {
    return answerVoucher(async () => ({
      items: await this.offers.queue(query.status ?? 'in_review'),
    }));
  }

  @Post(':offerId/decision')
  @RequiresPermission(FINANCE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Approve an offer for sale, or reject it with the reason.' })
  @ApiOkResponse({ description: 'The offer.' })
  @ApiConflictResponse({ description: 'The offer is not in review.' })
  decide(
    @Param() params: AdminVoucherOfferParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: VoucherOfferDecisionDto,
  ): Promise<VoucherOffer> {
    const parsed = VoucherOfferDecisionSchema.safeParse({
      approve: body.approve,
      ...(body.note === undefined ? {} : { note: body.note }),
    });
    if (!parsed.success) {
      throw new BadRequestException(
        parsed.error.issues[0]?.message ?? 'The decision is not valid.',
      );
    }
    return answerVoucher(() => this.offers.decide(params.offerId, parsed.data, principal.id));
  }

  @Post(':offerId/status')
  @RequiresPermission(FINANCE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Take an offer off sale: pause it or end it.' })
  @ApiOkResponse({ description: 'The offer.' })
  @ApiConflictResponse({ description: 'Not a move this offer can make.' })
  move(
    @Param() params: AdminVoucherOfferParamDto,
    @CurrentUser() principal: Principal,
    @Body() body: AdminVoucherOfferMoveDto,
  ): Promise<VoucherOffer> {
    return answerVoucher(() => this.offers.adminMove(params.offerId, body.status, principal.id));
  }
}
