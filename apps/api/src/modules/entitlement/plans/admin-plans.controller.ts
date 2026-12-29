/**
 * `/api/v1/admin/plans` — feature map §40's "Subscriptions → Plans /
 * Entitlements / Quotas" console (`PLAN-1`, `PLAN-2`).
 *
 * The plan builder feature map §29 calls "one plan builder for all modes": one
 * set of routes serving the consumer, business and organizer price lists,
 * because they differ by an `audience` column and nothing else.
 *
 * **Every route carries `@AdminOnly()` *and* names its permission.**
 * `@AdminOnly()` alone is sixteen roles wide; the permission is what keeps the
 * Read-only Auditor out of the writes, and `admin-routes.e2e.test.ts` sweeps
 * the shipped router to prove both halves. Reads take
 * `permission.plan.read`, writes `permission.plan.edit` — the split *is* the
 * auditor, since the auditor's grant is derived as every internal permission
 * whose `mutating` flag is false.
 *
 * **No `@Requires()` here.** PDD §6's `can()` gates *user* capabilities — plans,
 * quotas, geo — and the admin surface is gated by internal RBAC instead. Putting
 * an entitlement check on the console that edits entitlements would be circular.
 *
 * **The matrix is written whole.** `PUT /admin/plans/:id/entitlements` replaces
 * every cell, because an administrator editing a plan is looking at all of them
 * and a patch API makes "remove this grant" a different verb from "change it" —
 * which is how a revoked capability ends up still granted.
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
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';

import type { EntitlementValue } from '@jeiger/contracts';

import { AdminOnly, RequiresPermission } from '../../config/rbac/roles.guard.js';
import { CurrentUser } from '../../identity/current-user.decorator.js';
import type { Principal } from '../../identity/identity.types.js';
import { Plan } from '../entities/plan.entity.js';
import { UserSubscriptionRow } from '../entities/user-subscription.entity.js';
import {
  CreatePlanDto,
  GrantSubscriptionDto,
  ListPlansQueryDto,
  PlanEntitlementResponse,
  PlanIdParamDto,
  PlanSubscriberPageResponse,
  PlanSubscribersQueryDto,
  PlanResponse,
  PlanWithMatrixResponse,
  SetEntitlementsDto,
  SubscriptionIdParamDto,
  SubscriptionResponse,
  UpdatePlanDto,
  UserIdParamDto,
} from './dto/plans.dto.js';
import { PlanRejectedError, PlanService } from './plan.service.js';

@ApiTags('admin')
@ApiBearerAuth()
@AdminOnly()
@Controller({ path: 'admin', version: '1' })
export class AdminPlansController {
  constructor(private readonly plans: PlanService) {}

  @Get('plans')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({ summary: 'Every plan, optionally for one audience.' })
  @ApiOkResponse({ type: [PlanResponse] })
  async list(@Query() query: ListPlansQueryDto): Promise<PlanResponse[]> {
    const plans = await this.plans.list(query.audience);
    return plans.map((plan) => toPlanResponse(plan));
  }

  @Get('plans/:id')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({ summary: 'One plan and its entitlement matrix.' })
  @ApiOkResponse({ type: PlanWithMatrixResponse })
  async get(@Param() params: PlanIdParamDto): Promise<PlanWithMatrixResponse> {
    const found = await this.plans.get(params.id);
    if (found === undefined) throw new NotFoundException('There is no plan with that id.');

    return {
      plan: toPlanResponse(found.plan),
      entitlements: found.entitlements.map((cell) => toCellResponse(cell)),
    };
  }

  @Post('plans')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Create a plan.',
    description:
      'The slug is identity and cannot be changed afterwards — a cached upgradePath names it. ' +
      'A plan created as `active` must carry a price unless it is its audience’s free tier.',
  })
  @ApiCreatedResponse({ type: PlanResponse })
  async create(
    @Body() body: CreatePlanDto,
    @CurrentUser() actor: Principal,
  ): Promise<PlanResponse> {
    try {
      const plan = await this.plans.create(body.slug, body.audience, body.plan, actor.id);
      return toPlanResponse(plan);
    } catch (error) {
      throw mapRejection(error);
    }
  }

  @Put('plans/:id')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({ summary: 'Edit a plan. Audited; the diff is in admin_audit.' })
  @ApiOkResponse({ type: PlanResponse })
  async update(
    @Param() params: PlanIdParamDto,
    @Body() body: UpdatePlanDto,
    @CurrentUser() actor: Principal,
  ): Promise<PlanResponse> {
    try {
      const plan = await this.plans.update(params.id, body.plan, actor.id);
      if (plan === undefined) throw new NotFoundException('There is no plan with that id.');
      return toPlanResponse(plan);
    } catch (error) {
      throw mapRejection(error);
    }
  }

  @Put('plans/:id/entitlements')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Replace a plan’s entitlement matrix.',
    description:
      'A replace, not a patch: a cell that is absent is not granted. Subscribers feel the ' +
      'change within entitlement.cache_ttl_seconds — at most sixty seconds.',
  })
  @ApiOkResponse({ type: PlanWithMatrixResponse })
  async setEntitlements(
    @Param() params: PlanIdParamDto,
    @Body() body: SetEntitlementsDto,
    @CurrentUser() actor: Principal,
  ): Promise<PlanWithMatrixResponse> {
    try {
      const updated = await this.plans.setEntitlements(params.id, body.entitlements, actor.id);
      if (updated === undefined) throw new NotFoundException('There is no plan with that id.');

      return {
        plan: toPlanResponse(updated.plan),
        entitlements: updated.entitlements.map((cell) => toCellResponse(cell)),
      };
    } catch (error) {
      throw mapRejection(error);
    }
  }

  @Get('plans/:id/subscribers')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({
    summary: 'Who holds a plan now, newest first.',
    description:
      'TASK-329. The entitling subscriptions and the ones in dunning. For an add-on each row names the listing it was bought or granted for.',
  })
  @ApiOkResponse({ type: PlanSubscriberPageResponse })
  async subscribers(
    @Param() params: PlanIdParamDto,
    @Query() query: PlanSubscribersQueryDto,
  ): Promise<PlanSubscriberPageResponse> {
    const page = await this.plans.subscribersOf(params.id, {
      limit: query.limit ?? 25,
      offset: query.offset ?? 0,
    });
    return { items: page.items.map((row) => toSubscriptionResponse(row)), total: page.total };
  }

  @Get('users/:userId/subscriptions')
  @RequiresPermission('permission.plan.read')
  @ApiOperation({ summary: 'Every subscription an account holds, live or ended.' })
  @ApiOkResponse({ type: [SubscriptionResponse] })
  async subscriptions(@Param() params: UserIdParamDto): Promise<SubscriptionResponse[]> {
    const rows = await this.plans.subscriptionsFor(params.userId);
    return rows.map((row) => toSubscriptionResponse(row));
  }

  @Post('users/:userId/subscriptions')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'Grant an account a plan from the console.',
    description:
      'A comp, a partner arrangement or a manual fix. Purchased subscriptions arrive through ' +
      'commerce (PLAN-3), not here. Publishes subscription.changed, which invalidates the ' +
      'account’s entitlement cache in every replica.',
  })
  @ApiCreatedResponse({ type: SubscriptionResponse })
  async subscribe(
    @Param() params: UserIdParamDto,
    @Body() body: GrantSubscriptionDto,
    @CurrentUser() actor: Principal,
  ): Promise<SubscriptionResponse> {
    try {
      const row = await this.plans.subscribe(
        {
          userId: params.userId,
          planId: body.planId,
          status: body.status,
          endsAt: body.endsAt === undefined ? null : new Date(body.endsAt),
          ...(body.store === undefined ? {} : { store: body.store }),
          ...(body.businessId === undefined ? {} : { businessId: body.businessId }),
        },
        actor.id,
      );
      return toSubscriptionResponse(row);
    } catch (error) {
      throw mapRejection(error);
    }
  }

  @Delete('subscriptions/:id')
  @RequiresPermission('permission.plan.edit')
  @ApiOperation({
    summary: 'End a subscription.',
    description:
      'Marks it cancelled and stamps ends_at. The row is kept: an account that subscribes, ' +
      'cancels and returns has a history, and deleting it would lose the record of what they ' +
      'were entitled to when.',
  })
  @ApiOkResponse({ type: SubscriptionResponse })
  async unsubscribe(
    @Param() params: SubscriptionIdParamDto,
    @CurrentUser() actor: Principal,
  ): Promise<SubscriptionResponse> {
    const ended = await this.plans.unsubscribe(params.id, actor.id);
    if (ended === undefined) throw new NotFoundException('There is no subscription with that id.');
    return toSubscriptionResponse({ ...ended, status: 'cancelled' });
  }
}

/**
 * A service refusal as an HTTP status.
 *
 * `already_subscribed` is a 409 because the state is a fact about the account
 * rather than a fault in the request; everything else is a 400. A non-`Plan`
 * error is re-thrown untouched, so a `NotFoundException` raised above passes
 * through and a genuine fault still becomes a 500.
 */
function mapRejection(error: unknown): unknown {
  if (!(error instanceof PlanRejectedError)) return error;
  // TASK-092b · `interval_locked` is a fact about who holds the plan, too.
  return error.reason === 'already_subscribed' || error.reason === 'interval_locked'
    ? new ConflictException(error.message)
    : new BadRequestException(error.message);
}

function toCellResponse(cell: {
  featureKey: string;
  value: EntitlementValue;
}): PlanEntitlementResponse {
  return { featureKey: cell.featureKey, value: cell.value };
}

function toPlanResponse(plan: Plan): PlanResponse {
  return {
    id: plan.id,
    slug: plan.slug,
    audience: plan.audience,
    name: plan.name,
    description: plan.description,
    price: plan.priceJson,
    interval: plan.interval,
    geoPricing: plan.geoPricingJson,
    trialDays: plan.trialDays,
    introOffer: plan.introOfferJson,
    addons: plan.addonsJson,
    upgradePath: plan.upgradePath,
    graceDays: plan.graceDays,
    tax: plan.taxJson,
    categoryEligibility: plan.categoryEligibility,
    countryEligibility: plan.countryEligibility,
    storeProducts: plan.storeProductsJson,
    status: plan.status,
    isDefault: plan.isDefault,
    quantityRule: plan.quantityRuleJson,
    firstTimeFree: plan.firstTimeFree,
    updatedBy: plan.updatedBy,
    updatedAt: plan.updatedAt.toISOString(),
  };
}

function toSubscriptionResponse(row: UserSubscriptionRow): SubscriptionResponse {
  return {
    id: row.id,
    userId: row.userId,
    planId: row.planId,
    status: row.status,
    renewsAt: row.renewsAt === null ? null : row.renewsAt.toISOString(),
    endsAt: row.endsAt === null ? null : row.endsAt.toISOString(),
    store: row.store,
    externalId: row.externalId,
    businessId: row.businessId ?? null,
    createdAt: row.createdAt.toISOString(),
    // A row made in this request has no stamp yet on some paths; its creation is its last change.
    updatedAt: (row.updatedAt ?? row.createdAt).toISOString(),
  };
}
