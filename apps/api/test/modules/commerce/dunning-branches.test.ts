/**
 * `DunningService` — the edges `dunning.test.ts` does not reach (P26 ·
 * `PLAN-3`; TASK-092b lifetime rows).
 *
 * A lifetime row and a vanished row have nothing to recover; a plan that can
 * no longer be priced still gets its retries and a generic name in the copy;
 * an empty schedule falls back to a day; the retry worker does nothing
 * without a provider and never rethrows what the card said.
 */

import { describe, expect, it, vi } from 'vitest';

import type { BillingSubscriptionRow } from '../../../src/modules/commerce/entities/billing.entity.js';
import { DunningService } from '../../../src/modules/commerce/subscriptions/dunning.service.js';
import {
  ALICE,
  FakeNotifications,
  FakePlanPricing,
  FakeQueue,
  FakeStripeGateway,
  PREMIUM_PLAN,
  fakeConfig,
} from './support/commerce-fakes.js';

const HOUR = 3_600_000;

function build(
  row: Partial<BillingSubscriptionRow> | null,
  config: Record<string, unknown> = {},
  options: { vanishAfterPatch?: boolean } = {},
) {
  let current =
    row === null
      ? null
      : ({
          id: 'sub-row-1',
          userId: ALICE,
          planId: PREMIUM_PLAN,
          dunningAttempt: 0,
          nextRetryAt: null,
          graceEndsAt: null,
          perpetual: false,
          currency: 'USD',
          ...row,
        } as BillingSubscriptionRow);
  const patches: Record<string, unknown>[] = [];
  const store = {
    findById: async () => current,
    patch: async (_id: string, patch: Record<string, unknown>) => {
      patches.push(patch);
      if (options.vanishAfterPatch === true) current = null;
      else if (current !== null) current = { ...current, ...patch } as BillingSubscriptionRow;
    },
  };
  const queues = new FakeQueue();
  const notifications = new FakeNotifications();
  const stripe = new FakeStripeGateway();
  const pricing = new FakePlanPricing();
  const project = vi.fn(async () => undefined);
  const configStore = fakeConfig({
    'billing.dunning_schedule_hours': [24, 72],
    'billing.dunning_max_attempts': 3,
    'notification.web_base_url': 'https://jeiger.test',
    ...config,
  });
  const service = new DunningService(
    store as never,
    { project } as never,
    configStore,
    queues as never,
    notifications as never,
    stripe,
    pricing,
  );
  return { service, patches, queues, notifications, stripe, project };
}

const failed = { subscriptionId: 'sub-row-1', invoiceId: 'in_1', amount: 1_000 };

describe('onPaymentFailed', () => {
  it('does nothing for a row that is not there, or a lifetime purchase', async () => {
    for (const row of [null, { perpetual: true }]) {
      const { service, patches, queues, notifications } = build(row);
      // oxlint-disable-next-line no-await-in-loop -- independent services
      await service.onPaymentFailed(failed);
      expect(patches).toEqual([]);
      expect(queues.jobs).toEqual([]);
      expect(notifications.sent).toEqual([]);
    }
  });

  it('schedules a retry for a plan it cannot price, naming it generically and opening no grace', async () => {
    const { service, patches, queues, notifications } = build({});

    await service.onPaymentFailed({ ...failed, region: 'GB' });

    expect(patches[0]).toMatchObject({ dunningAttempt: 1, graceEndsAt: null });
    expect(queues.jobs[0]?.delay).toBeGreaterThan(23 * HOUR);
    expect(notifications.sent[0]?.variables).toMatchObject({
      planName: 'your plan',
      billingUrl: 'https://jeiger.test/settings/billing',
    });
  });

  it('falls back to a day when the schedule is empty', async () => {
    const { service, queues } = build({}, { 'billing.dunning_schedule_hours': [] });

    await service.onPaymentFailed(failed);

    const delay = queues.jobs[0]?.delay ?? 0;
    expect(delay).toBeGreaterThan(23 * HOUR);
    expect(delay).toBeLessThanOrEqual(24 * HOUR);
  });

  it('ends recovery for an unpriced plan with the generic name and an empty retry date', async () => {
    const { service, notifications } = build({ dunningAttempt: 3 });

    await service.onPaymentFailed(failed);

    expect(notifications.sent[0]?.variables).toMatchObject({ planName: 'your plan', retryOn: '' });
  });

  it('announces nothing when the row vanished before the notice', async () => {
    const { service, notifications, queues } = build({}, {}, { vanishAfterPatch: true });

    await service.onPaymentFailed(failed);

    expect(queues.jobs).toHaveLength(1);
    expect(notifications.sent).toEqual([]);
  });
});

describe('retry', () => {
  const job = { subscriptionId: 'sub-row-1', invoiceId: 'in_1', attempt: 1 };

  it('does nothing for a vanished row, a lifetime row, or without a provider', async () => {
    for (const row of [null, { perpetual: true, dunningAttempt: 1, nextRetryAt: new Date() }]) {
      const { service, stripe } = build(row);
      // oxlint-disable-next-line no-await-in-loop -- independent services
      await service.retry(job);
      expect(stripe.countOf('payInvoice')).toBe(0);
    }

    const offline = build({ dunningAttempt: 1, nextRetryAt: new Date() });
    offline.stripe.configured = false;
    await offline.service.retry(job);
    expect(offline.stripe.countOf('payInvoice')).toBe(0);
  });

  it('never rethrows what the provider threw, whatever it threw', async () => {
    const { service, stripe } = build({ dunningAttempt: 1, nextRetryAt: new Date() });
    stripe.payInvoice = async () => {
      throw 'provider string';
    };

    await expect(service.retry(job)).resolves.toBeUndefined();
  });
});
