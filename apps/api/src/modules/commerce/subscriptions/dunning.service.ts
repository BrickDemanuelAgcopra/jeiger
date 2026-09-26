/**
 * Failed-payment recovery — feature map §29's "failed-payment recovery" and
 * `PLAN-3`'s "failed-payment recovery" (P26).
 *
 * ## The cadence is configuration, and the *count* is a separate key
 *
 * `billing.dunning_schedule_hours` is a list of offsets from the failure —
 * `[24, 72, 168]` by default, a day then three days then a week — and
 * `billing.dunning_max_attempts` bounds how many are made. They are two keys
 * rather than one because the useful schedules are not evenly spaced (the
 * second attempt wants to be soon, for a card that was momentarily over its
 * limit; the last wants to be late, for a card that was replaced) and because
 * an operator who wants to leave recovery entirely to Stripe's own Smart
 * Retries sets the count to zero and changes nothing else.
 *
 * A schedule shorter than the attempt count repeats its last offset, so the two
 * keys cannot be set into a state where an attempt has no time to happen at.
 *
 * ## Grace and dunning are different clocks and both matter
 *
 * `plans.grace_days` decides how long the account stays **entitled** after a
 * failed renewal; the dunning schedule decides how often JEIGER **tries again**.
 * A plan can have a seven-day grace and three retries over a week, or a
 * zero-day grace and the same three retries — in which case the subscriber
 * loses the capability immediately and gets it back if a retry succeeds. Both
 * are intentional configurations and neither is derived from the other.
 *
 * ## Every attempt is announced, and the last one says so
 *
 * `account.billing_failure` is catalogued (P09) with exactly the variables this
 * needs: `displayName`, `planName`, `amount`, `retryOn`, `billingUrl`. It is
 * `transactional`, so a preference cannot suppress it — a subscriber about to
 * lose a plan they are paying for has to be told. The final attempt sends the
 * same template with `retryOn` empty, which is how the copy distinguishes "we
 * will try again on Tuesday" from "this was the last try".
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import {
  PLAN_PRICING,
  type PlanPricingPort,
} from '../../entitlement/subscriptions/plan-pricing.port.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { STRIPE_GATEWAY, type StripeGatewayPort } from '../stripe/stripe.gateway.js';
import { SubscriptionService } from './subscription.service.js';
import { SubscriptionStore } from './subscription.store.js';

/** The job a failed invoice schedules. */
export interface DunningJob {
  readonly subscriptionId: string;
  readonly invoiceId: string;
  readonly attempt: number;
}

export const DUNNING_JOB = 'dunning.retry';

@Injectable()
export class DunningService {
  private readonly logger = new Logger(DunningService.name);

  constructor(
    private readonly store: SubscriptionStore,
    private readonly subscriptions: SubscriptionService,
    private readonly config: ConfigStore,
    private readonly queues: QueueService,
    private readonly notifications: NotificationsService,
    @Inject(STRIPE_GATEWAY) private readonly stripe: StripeGatewayPort,
    @Inject(PLAN_PRICING) private readonly pricing: PlanPricingPort,
  ) {}

  /**
   * A renewal failed. Open (or advance) the recovery sequence.
   *
   * Called from the `invoice.payment_failed` handler, and idempotent on
   * `(subscription, invoice, attempt)` through the BullMQ job id — a webhook
   * redelivered twice schedules one retry.
   */
  async onPaymentFailed(args: {
    readonly subscriptionId: string;
    readonly invoiceId: string;
    readonly amount: number;
    readonly region?: string | undefined;
  }): Promise<void> {
    const row = await this.store.findById(args.subscriptionId);
    if (row === null) return;
    // TASK-092b · a lifetime purchase has no renewal to recover. Nothing in the
    // invoice path can name one (it has no Stripe subscription), and
    // `billing_subscriptions_perpetual_check` would refuse the retry columns
    // anyway; this says so before anything is scheduled or sent.
    if (row.perpetual) {
      this.logger.warn(`payment failure reported for lifetime purchase ${row.id}; ignored`);
      return;
    }

    const attempt = row.dunningAttempt + 1;
    const scope = args.region === undefined ? {} : { region: args.region };
    const [schedule, maxAttempts] = await Promise.all([
      this.config.get('billing.dunning_schedule_hours', scope),
      this.config.get('billing.dunning_max_attempts', scope),
    ]);

    const plan = await this.pricing.priceFor(row.planId, args.region);
    const graceEndsAt = graceWindowFor(plan?.graceDays ?? 0, row.graceEndsAt);

    if (attempt > maxAttempts) {
      // Recovery is over. The subscription is left where Stripe put it —
      // `past_due` or `unpaid` — and lapses when the grace window closes.
      // JEIGER does not cancel it: Stripe's own `cancel_at_period_end` and
      // dunning settings own that, and cancelling here would race them.
      await this.store.patch(row.id, { nextRetryAt: null, graceEndsAt });
      await this.subscriptions.project(row.id);
      await this.announce(row.id, args.amount, null, plan?.name ?? 'your plan');
      return;
    }

    // A schedule shorter than the attempt count repeats its last offset, so the
    // two keys cannot combine into an attempt with no time to happen at.
    const offsetHours = schedule[Math.min(attempt - 1, schedule.length - 1)] ?? 24;
    const retryAt = new Date(Date.now() + offsetHours * 60 * 60 * 1_000);

    await this.store.patch(row.id, {
      dunningAttempt: attempt,
      nextRetryAt: retryAt,
      graceEndsAt,
    });
    await this.subscriptions.project(row.id);

    await this.queues.add<DunningJob>(
      'billing',
      DUNNING_JOB,
      { subscriptionId: row.id, invoiceId: args.invoiceId, attempt },
      {
        delay: Math.max(0, retryAt.getTime() - Date.now()),
        idempotencyKey: `dunning:${row.id}:${args.invoiceId}:${attempt}`,
      },
    );

    await this.announce(row.id, args.amount, retryAt, plan?.name ?? 'your plan');
  }

  /**
   * One retry, run by the worker.
   *
   * Asks Stripe to attempt the open invoice again. The *outcome* arrives as a
   * webhook (`invoice.paid` or another `invoice.payment_failed`) rather than
   * being inferred from this call's return: Stripe may need a 3-D Secure
   * challenge, in which case the invoice is neither paid nor failed yet, and a
   * worker that decided from the return value would mark a live recovery dead.
   */
  async retry(job: DunningJob): Promise<void> {
    const row = await this.store.findById(job.subscriptionId);
    if (row === null || row.perpetual) return;

    // Somebody paid, cancelled or snoozed between scheduling and now.
    if (row.nextRetryAt === null || row.dunningAttempt !== job.attempt) {
      this.logger.debug(
        `dunning ${job.subscriptionId} attempt ${job.attempt} is stale; nothing to retry`,
      );
      return;
    }
    if (!this.stripe.isConfigured()) return;

    try {
      const invoice = await this.stripe.payInvoice(job.invoiceId);
      this.logger.log(
        `dunning ${job.subscriptionId} attempt ${job.attempt}: invoice ${invoice.id} is ${invoice.status}`,
      );
    } catch (error) {
      // Not rethrown. A declined card is the expected outcome of a retry, not a
      // job failure — retrying the *job* would attempt the same card again
      // immediately, outside the schedule an operator configured. The next
      // attempt is scheduled by the `invoice.payment_failed` webhook this call
      // provokes.
      this.logger.warn(
        `dunning ${job.subscriptionId} attempt ${job.attempt} did not settle: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }

  /**
   * A renewal (or a retry) succeeded. Close the sequence.
   *
   * Called from `invoice.paid`. Clearing `dunningAttempt` is what makes the
   * *next* failure start at attempt one rather than continuing a sequence from
   * six months ago.
   */
  async onPaymentSucceeded(subscriptionId: string): Promise<void> {
    await this.store.patch(subscriptionId, {
      dunningAttempt: 0,
      nextRetryAt: null,
      graceEndsAt: null,
    });
  }

  /**
   * `account.billing_failure`, once per attempt.
   *
   * `retryOn` empty is how the copy says "this was the last try" without a
   * second template — the catalogue declares the variable and the copy decides
   * what an empty one means, which is where a wording decision belongs.
   */
  private async announce(
    subscriptionId: string,
    amount: number,
    retryAt: Date | null,
    planName: string,
  ): Promise<void> {
    const row = await this.store.findById(subscriptionId);
    if (row === null) return;

    const webBaseUrl = await this.config.get('notification.web_base_url');

    await this.notifications.trigger({
      templateKey: 'account.billing_failure',
      recipients: [{ userId: row.userId }],
      variables: {
        displayName: '',
        planName,
        amount: formatMinorUnits(amount, row.currency),
        retryOn: retryAt?.toISOString() ?? '',
        billingUrl: `${webBaseUrl}/settings/billing`,
      },
      idempotencyKey: `billing_failure:${subscriptionId}:${row.dunningAttempt}`,
    });
  }
}

/**
 * When the grace window closes, given the plan's `grace_days`.
 *
 * Opened on the *first* failure and not moved by later ones: the window is
 * "how long after your payment failed do you keep the plan", and restarting it
 * on every retry would make a subscriber with three retries entitled for three
 * times the grace the plan promises.
 */
function graceWindowFor(graceDays: number, existing: Date | null): Date | null {
  if (existing !== null) return existing;
  if (graceDays <= 0) return null;
  return new Date(Date.now() + graceDays * 24 * 60 * 60 * 1_000);
}

/**
 * Minor units as a human amount for the template.
 *
 * `Intl.NumberFormat` with the *notification's* currency and no locale
 * argument, so the runtime's default is used — the locale a template renders in
 * is `notification.default_locale` and the notification pipeline applies it;
 * this is the fallback for an amount rendered before that is known. A wrong
 * thousands separator is a cosmetic bug; a wrong number is not, and the number
 * is what this preserves.
 */
function formatMinorUnits(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(amount / 100);
}
