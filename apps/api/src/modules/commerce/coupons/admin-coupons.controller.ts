/**
 * `/api/v1/admin/coupons` — feature map §39's "promo & intro offers".
 *
 * **Every route carries `@AdminOnly()` *and* names its permission.** Reads take
 * `permission.plan.read`, which the Read-only Auditor holds; writes take
 * `permission.plan.edit`, which it does not. A coupon changes what a plan costs,
 * so it belongs to the plan builder's permissions rather than to
 * `permission.finance.manage` — the same split `AdminPlansController` makes and
 * for the same reason the catalogue gives: "a fee schedule prices one
 * transaction; an entitlement cell decides who may reach a capability at all".
 *
 * **There is no update route.** A coupon whose *terms* changed is a new code,
 * for the reason a `fee_schedule` row is never edited: somebody has redeemed the
 * old one and their invoice has to stay explicable. Deactivating is the only
 * edit, and it does not revoke a discount already applied — Stripe holds that on
 * the subscription, and withdrawing a promotion should not claw back what people
 * already bought under it.
 */

import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Post,
  Put,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  CouponIdParamDto,
  CouponListResponse,
  CouponResponse,
  CreateCouponDto,
  SetCouponActiveDto,
} from '../dto/admin-commerce.dto.js';
import { CouponRejectedError, CouponService } from './coupon.service.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/coupons', version: '1' })
export class AdminCouponsController {
  constructor(private readonly coupons: CouponService) {}

  @Get()
  @RequiresPermission('permission.plan.read')
  @ApiOperation({ summary: 'Every coupon, newest first, with its redemption count.' })
  @ApiOkResponse({ type: CouponListResponse })
  async list(): Promise<CouponListResponse> {
    const items = await this.coupons.list();
    return { items: items as unknown as CouponResponse[] };
  }

  @Post()
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Create a coupon.',
    description:
      'Mirrored into Stripe on first use rather than now, so a deployment with no payment credentials can still write one.',
  })
  @ApiCreatedResponse({ type: CouponResponse })
  @ApiConflictResponse({ description: 'A coupon with that code already exists.' })
  @ApiBadRequestResponse({
    description:
      'A `fixed` coupon with no currency, a `pct` coupon above 100%, or `durationInPeriods` on a non-repeating coupon. `fieldErrors` names each.',
  })
  async create(
    @CurrentUser() principal: Principal,
    @Body() body: CreateCouponDto,
  ): Promise<CouponResponse> {
    try {
      const created = await this.coupons.create(body, principal.id);
      return created as unknown as CouponResponse;
    } catch (error) {
      throw mapCouponError(error);
    }
  }

  @Put(':id/active')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Turn a coupon off (or back on).',
    description:
      'The only edit. It does not revoke a discount already applied to a live subscription — withdrawing a promotion should not claw back what people bought under it.',
  })
  @ApiNoContentResponse()
  async setActive(
    @CurrentUser() principal: Principal,
    @Param() params: CouponIdParamDto,
    @Body() body: SetCouponActiveDto,
  ): Promise<void> {
    try {
      await this.coupons.setActive(params.id, body.active, principal.id);
    } catch (error) {
      throw mapCouponError(error);
    }
  }
}

/** `CouponRejectedError` is a client error; anything else is not this layer's. */
export function mapCouponError(error: unknown): unknown {
  if (!(error instanceof CouponRejectedError)) return error;
  switch (error.reason) {
    case 'code_taken':
      return new ConflictException(error.message);
    case 'not_found':
      return new NotFoundException(error.message);
    default:
      return new BadRequestException({
        message: error.message,
        reason: error.reason,
        fieldErrors: error.issues,
      });
  }
}
