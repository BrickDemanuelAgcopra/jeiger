/**
 * A restaurant's Order taps and the orders providers reported from them, for
 * the restaurant and for an administrator (TASK-339 · `MON-6`; feature map §39
 * commissions row).
 *
 * | Route | Answers |
 * | --- | --- |
 * | `GET /businesses/:id/ordering/referrals` | this restaurant's newest taps |
 * | `GET /businesses/:id/ordering/orders` | the orders reported from them, with where each claim stands |
 * | `GET /admin/ordering-referrals` | the newest taps, with whether an order was reported from each |
 * | `GET /admin/ordering-referrals/orders` | the newest reported orders, with the commission and its states |
 *
 * The restaurant's two ask `permission.business.analytics` at the business —
 * the key the click-out counts on its Analytics page ask, because these are
 * figures about the listing and not a change to its menu. That is why they are
 * a controller of their own beside `OrderingLinksController`, whose every
 * route is the menu manager's. No plan sells them (§29 sells ordering to no
 * tier), so they carry the permission and no feature key.
 *
 * The administrator's two read on `permission.plan.read`, the key the ordering
 * statements beside them read on (PRD §12 q1114), so the Read-only Auditor
 * sees them: an internal route.
 *
 * Reads only: a claim is moved by recording a provider's statement, never here.
 *
 * A row names its restaurant and nobody else — a referral stores a surface and
 * never a person (q887).
 */

import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiPropertyOptional,
  ApiTags,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, IsUUID, Max, Min } from 'class-validator';
import {
  REFERRAL_LIST_DEFAULT_LIMIT,
  REFERRAL_LIST_MAX_LIMIT,
  type AdminOrderingReferralList,
  type AdminReportedOrderList,
  type OrderingReferralList,
  type ReportedOrderList,
} from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { OrderingReferralsService } from './ordering-referrals.service.js';

const READ = 'permission.plan.read' as const;
const ANALYTICS = 'permission.business.analytics' as const;
const AT_BUSINESS = { scopeParam: 'businessId' } as const;

/** `?limit=` for a list of the newest rows. */
export class ReferralListQueryDto {
  @ApiPropertyOptional({
    minimum: 1,
    maximum: REFERRAL_LIST_MAX_LIMIT,
    description: '50 when absent.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(REFERRAL_LIST_MAX_LIMIT)
  limit?: number;
}

export class AdminReferralListQueryDto extends ReferralListQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Only this restaurant’s rows.' })
  @IsOptional()
  @IsUUID()
  businessId?: string;
}

@ApiTags('business-ordering')
@ApiBearerAuth()
@Controller({ path: 'businesses/:businessId/ordering', version: '1' })
export class OrderingReferralsController {
  constructor(private readonly referrals: OrderingReferralsService) {}

  @Get('referrals')
  @RequiresPermission(ANALYTICS, AT_BUSINESS)
  @ApiOperation({
    summary: 'This restaurant’s newest Order taps: which provider, which surface, when.',
    description:
      'Names nobody: a tap records a surface, never a person. `reported` says whether a ' +
      'provider reported an order from the tap; `total` counts every tap recorded.',
  })
  @ApiOkResponse({ description: 'An `OrderingReferralList`.' })
  list(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ReferralListQueryDto,
  ): Promise<OrderingReferralList> {
    return this.referrals.referralsOf(businessId, query.limit ?? REFERRAL_LIST_DEFAULT_LIMIT);
  }

  @Get('orders')
  @RequiresPermission(ANALYTICS, AT_BUSINESS)
  @ApiOperation({
    summary: 'The orders providers reported from this restaurant’s Order taps, newest first.',
    description:
      '`standing` is `pending` until a provider’s statement decides the claim, then `approved` ' +
      'or `rejected`; `reversed` when the provider cancelled the order. The commission is not here.',
  })
  @ApiOkResponse({ description: 'A `ReportedOrderList`.' })
  orders(
    @Param('businessId', ParseUUIDPipe) businessId: string,
    @Query() query: ReferralListQueryDto,
  ): Promise<ReportedOrderList> {
    return this.referrals.ordersOf(businessId, query.limit ?? REFERRAL_LIST_DEFAULT_LIMIT);
  }
}

@ApiTags('admin/ordering-referrals')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/ordering-referrals', version: '1' })
export class AdminOrderingReferralsController {
  constructor(private readonly referrals: OrderingReferralsService) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'The newest Order taps across every restaurant, or one restaurant’s.',
    description: 'Each row names its restaurant, its provider and the surface; never a person.',
  })
  @ApiOkResponse({ description: 'An `AdminOrderingReferralList`.' })
  list(@Query() query: AdminReferralListQueryDto): Promise<AdminOrderingReferralList> {
    return this.referrals.adminReferrals(
      query.businessId ?? null,
      query.limit ?? REFERRAL_LIST_DEFAULT_LIMIT,
    );
  }

  @Get('orders')
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'The newest orders providers reported, with each claim’s commission and state.',
  })
  @ApiOkResponse({ description: 'An `AdminReportedOrderList`.' })
  orders(@Query() query: AdminReferralListQueryDto): Promise<AdminReportedOrderList> {
    return this.referrals.adminOrders(
      query.businessId ?? null,
      query.limit ?? REFERRAL_LIST_DEFAULT_LIMIT,
    );
  }
}
