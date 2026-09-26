/**
 * TASK-092f · per-group Pro pricing and free-Starter eligibility (`MON-2`;
 * feature map §39 "Subscribe; group count drives price"; ADR-125).
 *
 * Three questions, all about an organizer's subscriptions, answered here so
 * `SubscriptionService` asks them and does not know how:
 *
 * 1. **At what quantity is this plan sold to this account?** `planQuantity`
 *    over the plan's rule and the groups the account runs (`ORGANIZER_GROUPS`).
 * 2. **Is a first-time-free plan free for this account?** `firstTimeOrganizer`
 *    over every subscription the account has ever held, by audience (q813).
 * 3. **Recount.** When a group is created, approved, closed, suspended or
 *    transferred, the quantity of each live Stripe subscription the organizer
 *    holds is recomputed from the count — **never incremented** — and Stripe is
 *    told the new absolute quantity, prorated by `billing.proration_behavior`.
 *
 * ## Why the recount holds no lock
 *
 * The write is a Stripe call. Holding a row lock (and its connection) across
 * it while the count is read through a second connection is the P60 pool
 * trap, and a lock would only serialise two recounts that each write an
 * *absolute* value. Instead every recount **ends by checking its own work**:
 * after writing it re-reads the count and goes round again if the count moved
 * meanwhile. Whichever recount writes last therefore compares what it wrote
 * with the live count, so two interleaved recounts converge on the truth; a
 * change after that is a new event and a new recount. The daily sweep is
 * bookkeeping for the one change no event names — the organizer a transfer
 * took a group *from* — and for an event that was lost (q810).
 *
 * ## What fails how
 *
 * A failed count or a failed Stripe call **throws**: the stored quantity is
 * left as it was, the event is redelivered, and the sweep retries tomorrow. A
 * zero from a failed read would re-bill a ten-group organizer at the plan's
 * minimum — a refund nobody decided.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { firstTimeOrganizer, planQuantity, type PlanQuantityRule } from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  PLAN_IN_FORCE,
  type PlanInForcePort,
} from '../../entitlement/subscriptions/plan-in-force.port.js';
import {
  PLAN_PRICING,
  type PlanPricingPort,
} from '../../entitlement/subscriptions/plan-pricing.port.js';
import { ORGANIZER_GROUPS, type OrganizerGroupsPort } from '../../group/organizer-groups.port.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { SubscriptionStore } from './subscription.store.js';

/** How many times a recount goes round when the count keeps moving under it. */
const RECOUNT_PASSES = 3;

/** What one recount did, for the log and the tests. */
export interface RecountOutcome {
  readonly userId: string;
  /** Subscriptions whose quantity was changed at Stripe and in the row. */
  readonly changed: number;
  /** The billable group count the last pass settled on, or `null` if none was needed. */
  readonly groups: number | null;
}

@Injectable()
export class OrganizerSeatsService {
  private readonly logger = new Logger(OrganizerSeatsService.name);

  constructor(
    private readonly store: SubscriptionStore,
    private readonly config: ConfigStore,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
    @Inject(PLAN_IN_FORCE) private readonly plans: PlanInForcePort,
    @Inject(ORGANIZER_GROUPS) private readonly groups: OrganizerGroupsPort,
  ) {}

  /** 1. The quantity a new subscription (or a plan change) is billed at. */
  async quantityFor(userId: string, rule: PlanQuantityRule | null): Promise<number> {
    return rule === null ? 1 : planQuantity(rule, await this.groups.billableGroupCount(userId));
  }

  /**
   * 2. Whether the account has never held an organizer subscription — paid,
   * free, cancelled or refunded. A plan whose audience can no longer be read
   * counts as organizer: the grant is refused rather than given twice.
   */
  async isFirstTimeOrganizer(userId: string): Promise<boolean> {
    const held = await this.store.listFor(userId);
    const audiences = await Promise.all(
      held.map(async (row) => ({
        audience: (await this.plans.audienceOf(row.planId)) ?? 'organizer',
      })),
    );
    return firstTimeOrganizer({ subscriptions: audiences });
  }

  /** 3. Bring every live Stripe subscription the account holds to its quantity. */
  async recount(userId: string): Promise<RecountOutcome> {
    if (!this.stripe.isConfigured()) {
      // Nothing can be billed, so there is nothing to re-quantify; the sweep
      // brings every row into line once a key is deployed.
      return { userId, changed: 0, groups: null };
    }

    let changed = 0;
    let settledOn: number | null = null;
    for (let pass = 0; pass < RECOUNT_PASSES; pass += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each pass checks the one before it.
      const outcome = await this.onePass(userId);
      changed += outcome.changed;
      settledOn = outcome.groups;
      if (outcome.changed === 0 || outcome.groups === null) break;
      // A write happened: did the count move while it was being made?
      // oxlint-disable-next-line no-await-in-loop -- the check is the point of the pass.
      if ((await this.groups.billableGroupCount(userId)) === outcome.groups) break;
    }

    if (changed > 0) {
      this.logger.log(
        `recounted ${userId}: ${String(changed)} subscription(s) re-quantified at ${String(settledOn)} group(s)`,
      );
    }
    return { userId, changed, groups: settledOn };
  }

  /**
   * The sweep: every account holding a live Stripe subscription, a keyset page
   * at a time. One account's failure is logged and the walk carries on — the
   * next run retries it.
   *
   * @returns how many accounts were recounted and how many failed.
   */
  async sweep(pageSize = 200): Promise<{ readonly accounts: number; readonly failed: number }> {
    let after: string | null = null;
    let accounts = 0;
    let failed = 0;
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- a keyset walk is sequential.
      const page = await this.store.accountsLiveAtStripe(after, pageSize);
      for (const userId of page) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- one account at a time keeps Stripe's rate limit.
          await this.recount(userId);
        } catch (error) {
          failed += 1;
          this.logger.error(
            `recount of ${userId} failed; the next sweep retries it: ` +
              (error instanceof Error ? error.message : String(error)),
          );
        }
      }
      accounts += page.length;
      if (page.length < pageSize) break;
      after = page.at(-1) ?? null;
    }
    return { accounts, failed };
  }

  private async onePass(userId: string): Promise<RecountOutcome> {
    const rows = await this.store.listLiveAtStripe(userId);
    let groups: number | null = null;
    let changed = 0;

    for (const row of rows) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of rows per account.
      const rule = await this.pricing.quantityRuleOf(row.planId);
      if (rule === undefined || row.stripeSubscriptionId === null) continue;
      if (rule !== null && groups === null) {
        // oxlint-disable-next-line no-await-in-loop -- read once, only when a rule needs it.
        groups = await this.groups.billableGroupCount(userId);
      }
      const desired = planQuantity(rule, groups ?? 0);
      if (row.quantity === desired) continue;

      // oxlint-disable-next-line no-await-in-loop -- proration is per plan.
      const prorationBehavior = await this.config.get('billing.proration_behavior', {
        planId: row.planId,
      });
      // Stripe first: a row that says 4 while Stripe bills 3 would be a
      // statement that is false, and the next pass corrects the row anyway.
      // oxlint-disable-next-line no-await-in-loop -- one subscription at a time.
      await this.stripe.setSubscriptionQuantity({
        subscriptionId: row.stripeSubscriptionId,
        quantity: desired,
        prorationBehavior,
      });
      // oxlint-disable-next-line no-await-in-loop -- the row follows the call it describes.
      await this.store.patch(row.id, { quantity: desired });
      changed += 1;
    }

    return { userId, changed, groups };
  }
}
