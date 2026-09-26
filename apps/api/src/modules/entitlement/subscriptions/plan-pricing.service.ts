/**
 * The `PLAN_PRICING` implementation — see the port for why it exists.
 *
 * Since TASK-092c (ADR-123) a plan's price is the answer of its **price book**:
 * the plan builder's own fields read as the book's oldest rows
 * (`legacyPriceRows`: the list price, one row per `geo_pricing_json` country,
 * the intro offer on the rows in its own currency) plus every `plan_prices` row,
 * resolved by `resolvePriceBook` for the buyer's country, platform and
 * price-test variant at an instant. The P26 precedence — intro offer on top of
 * the country's price, on top of the list price — is what that rule gives a
 * plan with no book rows, so every earlier caller prices exactly as before.
 *
 * **An intro offer has its own currency and it is not converted.** An intro
 * price written in USD on a plan that sells in GBP applies nowhere; billing does
 * not paper over a plan-builder mistake by converting.
 *
 * **A price test assigns by the flags' hash.** A buyer's variant is
 * `rolloutBucket(userId, 'price_test:<key>')` laid over the variants' shares
 * (`assignPriceVariant`), so the same person is quoted the same price on every
 * page and every pod — which is what makes the price shown the price charged. A
 * visitor has no id and is always priced as control.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Not, Repository } from 'typeorm';
import {
  assignPriceVariant,
  introOfferExpressible,
  legacyPriceRows,
  resolvePriceBook,
  type BillingStore,
  type CurrencyCode,
  type PlanQuantityRule,
  type PriceBookRow,
} from '@jeiger/contracts';

import { rolloutBucket } from '../../../common/rollout-bucket.js';
import { Plan } from '../entities/plan.entity.js';
import { PlanPriceRow, PriceTestRow } from '../entities/price-book.entity.js';
import type {
  PlanPricingPort,
  PriceQuoteContext,
  ResolvedPlanPrice,
  StorePlan,
} from './plan-pricing.port.js';

/** The salt a price test's cohort hash carries, so it never shares a flag's bucket. */
export const priceTestBucketKey = (testKey: string): string => `price_test:${testKey}`;

@Injectable()
export class PlanPricingService implements PlanPricingPort {
  private readonly logger = new Logger(PlanPricingService.name);

  constructor(
    @InjectRepository(Plan) private readonly plans: Repository<Plan>,
    @InjectRepository(PlanPriceRow) private readonly prices: Repository<PlanPriceRow>,
    @InjectRepository(PriceTestRow) private readonly tests: Repository<PriceTestRow>,
  ) {}

  priceFor(planId: string, country?: string): Promise<ResolvedPlanPrice | null> {
    return this.quote(planId, { country });
  }

  async quote(planId: string, context: PriceQuoteContext): Promise<ResolvedPlanPrice | null> {
    const plan = await this.plans.findOne({ where: { id: planId } });
    if (plan === null) return null;

    // Not sellable: a draft has no settled price, a retired plan is off the
    // price list, and the audience default is held by everybody without
    // subscribing. Returning any of them would let a client subscribe to a plan
    // by guessing its id.
    if (plan.status !== 'active' || plan.isDefault) return null;

    const { country } = context;
    if (
      plan.countryEligibility.length > 0 &&
      (country === undefined || !plan.countryEligibility.includes(country))
    ) {
      return null;
    }

    const platform = context.platform ?? 'web';
    const [rows, running] = await Promise.all([
      this.prices.find({ where: { planId } }),
      this.tests.findOne({ where: { planId, status: 'running' } }),
    ]);

    const userId = context.userId ?? null;
    const variant =
      running === null || userId === null
        ? null
        : assignPriceVariant(
            rolloutBucket(userId, priceTestBucketKey(running.key)),
            running.variants,
          );

    const book: PriceBookRow[] = [
      ...legacyPriceRows({
        price: plan.priceJson,
        geoPricing: plan.geoPricingJson,
        introOffer: plan.introOfferJson,
      }),
      ...rows.map(toBookRow),
    ];
    const row = resolvePriceBook(book, {
      country,
      platform,
      at: context.at ?? new Date(),
      variants: running === null || variant === null ? new Map() : new Map([[running.id, variant]]),
    });
    if (row === null) return null;

    if (row.id === null && plan.introOfferJson != null && row.intro === null) {
      this.logger.warn(
        `plan ${plan.id} has an intro offer in ${plan.introOfferJson.price.currency} but sells in ${row.currency}; ` +
          'charging the list price. Fix the plan rather than converting.',
      );
    }
    const intro = row.intro !== null && introOfferExpressible(plan.interval) ? row.intro : null;
    if (row.intro !== null && intro === null) {
      this.logger.warn(
        `plan ${plan.id} is billed ${plan.interval}, which cannot carry an intro offer; charging the list price`,
      );
    }

    return {
      planId: plan.id,
      name: plan.name,
      audience: plan.audience,
      interval: plan.interval,
      amount: intro === null ? row.amount : intro.amount,
      currency: row.currency as CurrencyCode,
      listAmount: row.amount,
      introPeriods: intro === null ? 0 : intro.periods,
      introAmount: intro === null ? null : intro.amount,
      platform,
      priceRowId: row.id,
      priceTest: running === null || variant === null ? null : { testId: running.id, variant },
      trialDays: plan.trialDays,
      graceDays: plan.graceDays,
      countryEligibility: plan.countryEligibility,
      quantityRule: plan.quantityRuleJson,
      firstTimeFree: plan.firstTimeFree,
    };
  }

  async planForStoreProduct(store: BillingStore, productId: string): Promise<StorePlan | null> {
    // JSONB containment, so the lookup is the column's own shape rather than a
    // path expression; a product id mapped to two plans is a catalogue mistake
    // and the older plan wins deterministically.
    const plan = await this.plans
      .createQueryBuilder('plan')
      .where('plan.store_products_json @> CAST(:needle AS jsonb)', {
        needle: JSON.stringify({ [store]: productId }),
      })
      .andWhere("plan.status <> 'draft'")
      .andWhere('plan.is_default = false')
      .orderBy('plan.created_at', 'ASC')
      .getOne();
    return plan === null ? null : toStorePlan(plan, store);
  }

  async quantityRuleOf(planId: string): Promise<PlanQuantityRule | null | undefined> {
    const plan = await this.plans.findOne({ where: { id: planId } });
    return plan === null ? undefined : plan.quantityRuleJson;
  }

  async storeCatalogue(store: BillingStore): Promise<readonly StorePlan[]> {
    const plans = await this.plans.find({
      where: { status: 'active', isDefault: false, storeProductsJson: Not(IsNull()) },
      order: { createdAt: 'ASC' },
    });
    return plans
      .map((plan) => toStorePlan(plan, store))
      .filter((plan): plan is StorePlan => plan !== null);
  }
}

export function toBookRow(row: PlanPriceRow): PriceBookRow {
  return {
    id: row.id,
    country: row.country,
    platform: row.platform,
    currency: row.currency,
    amount: row.amount,
    intro:
      row.introAmount === null || row.introPeriods === null
        ? null
        : { amount: row.introAmount, periods: row.introPeriods },
    priceTestId: row.priceTestId,
    variant: row.variant,
    effectiveFrom: row.effectiveFrom,
    effectiveUntil: row.effectiveUntil,
  };
}

function toStorePlan(plan: Plan, store: BillingStore): StorePlan | null {
  const productId = plan.storeProductsJson?.[store];
  if (productId == null) return null;
  return {
    planId: plan.id,
    name: plan.name,
    audience: plan.audience,
    interval: plan.interval,
    productId,
    graceDays: plan.graceDays,
  };
}
