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
 *
 * ## The price is the viewer's quote (TASK-092c)
 *
 * The price and intro offer are what the price book charges **this** viewer:
 * their country (the edge's), the web platform, and — when signed in — their
 * price-test variant; a visitor is priced as control. A page that showed the
 * plan's global price while the checkout charged the book's would be a price
 * shown and a different price taken. A plan that is not sold to the viewer
 * (country eligibility, no price in force) is left out, and the audience
 * default is listed as it always was: nobody buys it.
 */

import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { FeatureAudience } from '@jeiger/contracts';

import { Public } from '../../../common/decorators/public.decorator.js';
import type { RequestWithPrincipal } from '../../identity/current-user.decorator.js';
import type { Plan } from '../entities/plan.entity.js';
import type { ResolvedPlanPrice } from '../subscriptions/plan-pricing.port.js';
import { PlanPricingService } from '../subscriptions/plan-pricing.service.js';
import { ListPlansQueryDto, PublicPlanResponse } from './dto/plans.dto.js';
import { PlanService } from './plan.service.js';

@ApiTags('plans')
@Controller({ path: 'plans', version: '1' })
export class PlansController {
  constructor(
    private readonly plans: PlanService,
    private readonly pricing: PlanPricingService,
  ) {}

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
  async list(
    @Query() query: ListPlansQueryDto,
    // `@Req()` rather than `@CurrentUser()`: this route is `@Public()`, and the
    // parameter decorator refuses a request with no principal (P86c).
    @Req() request: RequestWithPrincipal & { geo?: { country?: string } },
  ): Promise<PublicPlanResponse[]> {
    const plans = await this.plans.list(query.audience as FeatureAudience | undefined);
    const country = request.geo?.country;
    const userId = request.user?.id ?? null;
    const listed = await Promise.all(
      plans
        .filter((plan) => plan.status === 'active')
        .map(async (plan) => {
          if (plan.isDefault) return toPublicPlan(plan, null);
          const quote = await this.pricing.quote(plan.id, {
            country: typeof country === 'string' && country.length === 2 ? country : undefined,
            platform: 'web',
            userId,
          });
          return quote === null ? null : toPublicPlan(plan, quote);
        }),
    );
    return listed.filter((plan): plan is PublicPlanResponse => plan !== null);
  }
}

function toPublicPlan(plan: Plan, quote: ResolvedPlanPrice | null): PublicPlanResponse {
  return {
    id: plan.id,
    slug: plan.slug,
    audience: plan.audience,
    name: plan.name,
    description: plan.description,
    price: quote === null ? plan.priceJson : { amount: quote.listAmount, currency: quote.currency },
    interval: plan.interval,
    trialDays: plan.trialDays,
    introOffer:
      quote === null
        ? plan.introOfferJson
        : quote.introAmount === null
          ? null
          : {
              price: { amount: quote.introAmount, currency: quote.currency },
              periods: quote.introPeriods,
            },
    upgradePath: plan.upgradePath,
    isDefault: plan.isDefault,
    quantityRule: plan.quantityRuleJson,
    firstTimeFree: plan.firstTimeFree,
  } as PublicPlanResponse;
}
