/**
 * TASK-092b · the pieces of lifetime plans a unit test can hold: the
 * migration's literal statuses, the refusals' HTTP shape, and the two routes'
 * declared contract. Behaviour against PostgreSQL is
 * `test/integration/lifetime-plans.integration.test.ts`.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ConflictException } from '@nestjs/common';
import { ENTITLING_SUBSCRIPTION_STATUSES, SUBSCRIPTION_STATUSES } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { mapSubscriptionError } from '../../../src/modules/commerce/subscriptions/me-subscriptions.controller.js';
import { SubscriptionRejectedError } from '../../../src/modules/commerce/subscriptions/subscription.service.js';
import { LIVE_SUBSCRIPTION_STATUSES } from '../../../src/modules/commerce/subscriptions/subscription.store.js';
import { REQUIRES_IDEMPOTENCY_KEY } from '../../../src/infra/idempotency/idempotency.decorator.js';
import { MeSubscriptionsController } from '../../../src/modules/commerce/subscriptions/me-subscriptions.controller.js';

const MIGRATION = readFileSync(
  join(import.meta.dirname, '../../../src/migrations/1789008600000-LifetimePlans.ts'),
  'utf8',
);

describe('billing_subscriptions_perpetual_check', () => {
  const literal = /status IN \(([^)]*)\)/u.exec(MIGRATION)?.[1];
  const statuses = literal?.split(',').map((value) => value.trim().replaceAll("'", '')) ?? [];

  it('writes its statuses literally, as a subset of SUBSCRIPTION_STATUSES', () => {
    // A literal rather than `${list(…)}`: they are not a catalogue, and
    // `check-catalogues.test.ts` watches only that form (P86a). Changing them
    // means a migration, which this test forces.
    expect(statuses).toEqual(['active', 'cancelled', 'expired']);
    for (const status of statuses) expect(SUBSCRIPTION_STATUSES).toContain(status);
  });

  it('admits exactly one entitling status, so a perpetual row is held or taken back', () => {
    expect(
      statuses.filter((status) => ENTITLING_SUBSCRIPTION_STATUSES.includes(status as never)),
    ).toEqual(['active']);
    // `past_due` is live for the one-per-plan index but not entitling; a
    // perpetual row can never be in it.
    expect(
      statuses.filter((status) => LIVE_SUBSCRIPTION_STATUSES.includes(status as never)),
    ).toEqual(['active']);
  });

  it('refuses every column a renewal writes', () => {
    for (const clause of [
      'current_period_end IS NULL',
      'trial_ends_at IS NULL',
      'grace_ends_at IS NULL',
      'next_retry_at IS NULL',
      'dunning_attempt = 0',
      'snoozed_until IS NULL',
      'stripe_subscription_id IS NULL',
      'NOT auto_renew',
      'NOT cancel_at_period_end',
    ]) {
      expect(MIGRATION).toContain(clause);
    }
  });
});

describe('the refusals', () => {
  it.each(['one_off_plan', 'not_renewing', 'not_refundable', 'window_closed'] as const)(
    '%s is a 409 that carries its reason',
    (reason) => {
      const mapped = mapSubscriptionError(new SubscriptionRejectedError(reason, 'No.', 'lifetime'));
      expect(mapped).toBeInstanceOf(ConflictException);
      expect((mapped as ConflictException).getResponse()).toMatchObject({
        reason,
        detail: 'lifetime',
      });
    },
  );

  it('recurring_plan is a 400: the request named the wrong kind of plan', () => {
    const mapped = mapSubscriptionError(new SubscriptionRejectedError('recurring_plan', 'No.'));
    expect((mapped as ConflictException).getStatus()).toBe(400);
  });
});

describe('the two routes', () => {
  it.each(['buyLifetime', 'refundLifetime'] as const)(
    '%s requires an Idempotency-Key — both move money',
    (handler) => {
      const method = MeSubscriptionsController.prototype[handler];
      expect(Reflect.getMetadata(REQUIRES_IDEMPOTENCY_KEY, method)).toBeTruthy();
    },
  );
});
