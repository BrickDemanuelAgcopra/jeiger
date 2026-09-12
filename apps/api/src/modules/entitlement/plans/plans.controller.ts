/**
 * `GET /api/v1/plans` — the plan catalogue a subscriber picks from
 * (`PLAN-1`, feature map §29).
 *
 * ## The gap this closes
 *
 * Until `TASK-033` every read of `plans` was behind `permission.plan.read` on
 * `/admin/plans`, which is an internal permission no customer holds. That was
 * correct while the only surface was the plan *builder*; it stops being correct
 * the moment a business dashboard has to draw a subscribe button, because
 * "which plans exist and what do they cost" is the one question a buyer has and
 * no route answered it.
 *
 * ## `@Public()`, and why that is not a leak
 *
 * A price list is the most public thing a subscription business has — it is on
 * the marketing site. What this returns is exactly what a pricing page shows:
 * the name, the description, the price, the interval, the trial and the intro
 * offer. What it does **not** return is anything an administrator decides in
 * private: `updatedBy`, `storeProducts` (the Apple and Google product ids),
 * `categoryEligibility`, `countryEligibility` and `geoPricing` in full.
 *
 * ## Only `active` plans, and that is a filter rather than a convenience
 *
 * `draft` is a plan being written and `retired` is one nobody may join. A
 * catalogue that returned either would be a subscribe button that answers 422,
 * or worse, one that works and puts somebody on a plan that was being drafted.
 * The admin console keeps the unfiltered view.
 *
 * ## The entitlement matrix is deliberately absent
 *
 * Feature map §29 lists roughly forty capabilities per plan, and rendering a
 * comparison table of them is a pricing-page problem rather than a dashboard
 * one — `can()` already answers "may I do this" for the plan somebody is on,
 * which is what a dashboard actually gates on. PRD §12 records that a feature
 * comparison needs this route to grow an `entitlements` field first.
 */

import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FeatureAudience } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import type { Plan } from '../entities/plan.entity.js';
import { ListPlansQueryDto, PublicPlanResponse } from './dto/plans.dto.js';
import { PlanService } from './plan.service.js';

@ApiTags('plans')
@Controller({ path: 'plans', version: '1' })
export class PlansController {
  constructor(private readonly plans: PlanService) {}

  @Get()
  @Public()
  @ApiOperation({
    summary: 'The plans on sale, optionally for one audience (PLAN-1).',
    description:
      'Active plans only — a draft is being written and a retired one nobody may join, so ' +
      'returning either would be a subscribe button that refuses. The fields an administrator ' +
      'decides in private (store product ids, eligibility lists, who last edited it) are not ' +
      'included; the entitlement matrix is not either — `GET /me/can` is what answers whether a ' +
      'capability is available.',
  })
  @ApiOkResponse({ type: [PublicPlanResponse] })
  async list(@Query() query: ListPlansQueryDto): Promise<PublicPlanResponse[]> {
    const plans = await this.plans.list(query.audience as FeatureAudience | undefined);
    return plans.filter((plan) => plan.status === 'active').map((plan) => toPublicPlan(plan));
  }
}

function toPublicPlan(plan: Plan): PublicPlanResponse {
  return {
    id: plan.id,
    slug: plan.slug,
    audience: plan.audience,
    name: plan.name,
    description: plan.description,
    price: plan.priceJson,
    interval: plan.interval,
    trialDays: plan.trialDays,
    introOffer: plan.introOfferJson,
    upgradePath: plan.upgradePath,
    isDefault: plan.isDefault,
  } as PublicPlanResponse;
}
