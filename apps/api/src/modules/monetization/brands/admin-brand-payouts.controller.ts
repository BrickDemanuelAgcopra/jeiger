/**
 * `/api/v1/admin/brand-payouts` — what JEIGER has paid white-label brands'
 * operators (TASK-107i · `MON-4`; feature map §39 "payment accounts";
 * ADR-171; the console is TASK-107e).
 *
 * Read on `permission.plan.read`, retried on `permission.finance.manage` —
 * the tenant manager's pair (PRD §12 q1174), and the affiliates' payouts'.
 * The payouts are `commerce`'s (`BRAND_REV_SHARE`); a retry is audited here,
 * after the attempt, with the payout before and after. No `@Requires()`:
 * internal routes (the `/admin/flags` reasoning).
 */

import { Controller, Get, HttpCode, HttpStatus, Inject, Param, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type { BrandPayout, BrandPayoutList } from '@jeiger/contracts';

import {
  BRAND_REV_SHARE,
  type BrandRevSharePort,
} from '../../commerce/brand-rev-share/brand-rev-share.port.js';
import { AuditService } from '../../config/audit.service.js';
import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { BRAND_AUDIT, BRAND_AUDIT_ENTITY, BRANDS_DEFAULT_PAGE } from './brands.constants.js';
import { BrandPayoutListQueryDto, BrandPayoutParamDto } from './brands.dto.js';
import { run } from './brands.http.js';

const READ = 'permission.plan.read' as const;
const WRITE = 'permission.finance.manage' as const;

@ApiTags('admin/brands')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin/brand-payouts', version: '1' })
export class AdminBrandPayoutsController {
  constructor(
    @Inject(BRAND_REV_SHARE) private readonly revShare: BrandRevSharePort,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequiresPermission(READ)
  @ApiOperation({
    summary: 'Payouts to brand operators, newest first, by brand and status.',
    description:
      'TASK-107i · ADR-171. Each payout claims the accrual and reversal entries it paid, one line each.',
  })
  @ApiOkResponse({ description: 'A `BrandPayoutList`.' })
  async list(@Query() query: BrandPayoutListQueryDto): Promise<BrandPayoutList> {
    return this.revShare.list({
      brandId: query.brandId ?? null,
      status: query.status ?? null,
      after: query.after ?? null,
      limit: query.limit ?? BRANDS_DEFAULT_PAGE,
    });
  }

  @Get(':payoutId')
  @RequiresPermission(READ)
  @ApiOperation({ summary: 'One payout to a brand operator, with the entries it claimed.' })
  @ApiOkResponse({ description: 'The `BrandPayout`.' })
  @ApiNotFoundResponse({ description: 'No such payout.' })
  async get(@Param() params: BrandPayoutParamDto): Promise<BrandPayout> {
    return run(async () => this.revShare.get(params.payoutId));
  }

  @Post(':payoutId/retry')
  @HttpCode(HttpStatus.OK)
  @RequiresPermission(WRITE)
  @ApiOperation({
    summary: 'Try a failed payout again now.',
    description:
      'The same ledger row and the same Stripe idempotency key, so a transfer Stripe already made is answered, never made twice. Audited.',
  })
  @ApiOkResponse({
    description: 'The `BrandPayout` after the attempt — `paid`, or `failed` again with why.',
  })
  @ApiNotFoundResponse({ description: 'No such payout.' })
  @ApiConflictResponse({ description: '`not_retryable`: only a failed payout is tried again.' })
  async retry(
    @CurrentUser() principal: Principal,
    @Param() params: BrandPayoutParamDto,
  ): Promise<BrandPayout> {
    return run(async () => {
      const { before, after } = await this.revShare.retry(params.payoutId);
      await this.audit.record({
        actorId: principal.id,
        action: BRAND_AUDIT.payoutRetry,
        entityType: BRAND_AUDIT_ENTITY.payout,
        entityId: params.payoutId,
        before: { status: before.status, attempts: before.attempts },
        after: { status: after.status, attempts: after.attempts, lastError: after.lastError },
      });
      return after;
    });
  }
}
