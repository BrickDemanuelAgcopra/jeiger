/**
 * The `PLAN_PRICING` implementation — see the port for why it exists.
 *
 * The whole of it is one precedence rule, stated once so `modules/commerce`
 * cannot get it wrong and P92's price book can change it without touching the
 * module that charges:
 *
 * > **intro offer > geo pricing > list price.**
 *
 * The order is the one the plan builder's own fields imply. `geo_pricing_json`
 * is "the price in this country" — a *different* list price, not a discount —
 * so it replaces `price_json` wherever it has an entry. `intro_offer_json` is
 * "cheaper for the first N periods", which is a discount on whatever the list
 * price turned out to be, so it wins over both. A country with its own price
 * and an intro offer therefore pays the intro amount, and `listAmount` reports
 * the country's price rather than the global one — which is what a client
 * showing "£4 for three months, then £8" needs.
 *
 * **An intro offer has its own currency and it is not converted.** If an
 * administrator writes an intro price in USD on a plan that sells in GBP, this
 * returns the *list* price rather than a number in the wrong currency: the
 * charge would otherwise be silently wrong in one market. The mismatch is a
 * plan-builder mistake and the console shows it; billing does not paper over it.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { Plan } from '../entities/plan.entity.js';
import type { PlanPricingPort, ResolvedPlanPrice } from './plan-pricing.port.js';

@Injectable()
export class PlanPricingService implements PlanPricingPort {
  private readonly logger = new Logger(PlanPricingService.name);

  constructor(@InjectRepository(Plan) private readonly plans: Repository<Plan>) {}

  async priceFor(planId: string, country?: string): Promise<ResolvedPlanPrice | null> {
    const plan = await this.plans.findOne({ where: { id: planId } });
    if (plan === null) return null;

    // Not sellable: a draft has no settled price, a retired plan is off the
    // price list, and the audience default is held by everybody without
    // subscribing. Returning any of them would let a client subscribe to a plan
    // by guessing its id.
    if (plan.status !== 'active' || plan.isDefault) return null;

    if (
      plan.countryEligibility.length > 0 &&
      (country === undefined || !plan.countryEligibility.includes(country))
    ) {
      return null;
    }

    const geo = country === undefined ? undefined : plan.geoPricingJson[country];
    const list = geo ?? plan.priceJson;
    if (list == null) return null;

    const intro = plan.introOfferJson;
    const introApplies = intro != null && intro.price.currency === list.currency;
    if (intro != null && !introApplies) {
      this.logger.warn(
        `plan ${plan.id} has an intro offer in ${intro.price.currency} but sells in ${list.currency}; ` +
          'charging the list price. Fix the plan rather than converting.',
      );
    }

    return {
      planId: plan.id,
      name: plan.name,
      audience: plan.audience,
      interval: plan.interval,
      amount: introApplies ? intro.price.amount : list.amount,
      currency: list.currency,
      listAmount: list.amount,
      introPeriods: introApplies ? intro.periods : 0,
      trialDays: plan.trialDays,
      graceDays: plan.graceDays,
      countryEligibility: plan.countryEligibility,
    };
  }
}
