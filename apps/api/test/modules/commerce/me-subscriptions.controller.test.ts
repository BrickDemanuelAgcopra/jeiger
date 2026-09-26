/**
 * `/me/subscriptions` below the guards (`PLAN-3`, feature map §29).
 *
 * `subscription.service.test.ts` covers the lifecycle. What this controller
 * decides, and what nothing reached:
 *
 * 1. **`mapSubscriptionError`, all eleven reasons.** Four get their own status
 *    and the rest become a 400 carrying a machine-readable `reason` — which is
 *    what lets a checkout screen say "add a card" rather than "something went
 *    wrong". `payments_frozen` is a 403 and `not_configured` a **503**, because
 *    the first is about this account and the second about this deployment.
 * 2. **The region comes from the edge, the idempotency key from the header, and
 *    both are omitted rather than sent as `undefined`.** The key is *namespaced*
 *    before it reaches Stripe, because JEIGER's key is scoped to one route and
 *    Stripe's is global to the account — two endpoints sharing a client-generated
 *    key would collide there and the second would silently return the first's
 *    object.
 * 3. **The cancellation cross-field rule is the contract's**, so the web client
 *    and the API cannot disagree about it: reason `other` needs a comment, and the
 *    refusal carries `fieldErrors` a form can bind to a control.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import type { Principal } from '../../../src/modules/identity/identity.types.js';
import {
  MeSubscriptionsController,
  mapSubscriptionError,
} from '../../../src/modules/commerce/subscriptions/me-subscriptions.controller.js';
import { SubscriptionRejectedError } from '../../../src/modules/commerce/subscriptions/subscription.service.js';

const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;

const subscription = { id: 'sub_1', planId: 'plan_1', status: 'active' };

const controllerWith = (
  service: Record<string, unknown>,
): { controller: MeSubscriptionsController; calls: unknown[] } => {
  const calls: unknown[] = [];
  const wrapped: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(service)) {
    wrapped[name] = async (args: unknown) => {
      calls.push(args);
      if (typeof value === 'function') return (value as () => unknown)();
      return value;
    };
  }
  return { controller: new MeSubscriptionsController(wrapped as never, wrapped as never), calls };
};

describe('listing', () => {
  it('answers the whole history, cancelled rows included', async () => {
    // What somebody used to pay for is part of their history.
    const { controller } = controllerWith({
      historyFor: [subscription, { id: 'sub_0', status: 'cancelled' }],
    });

    expect((await controller.list(ACTOR)).items).toHaveLength(2);
  });
});

describe('subscribing', () => {
  it('defaults the surface and omits the optional fields', async () => {
    const { controller, calls } = controllerWith({ subscribe: subscription });

    await controller.subscribe(ACTOR, {} as never, { planId: 'plan_1' } as never);

    expect(calls[0]).toEqual({
      userId: ACTOR.id,
      input: { planId: 'plan_1', surface: 'checkout' },
    });
  });

  it('passes the payment method, the coupon and the surface it was given', async () => {
    const { controller, calls } = controllerWith({ subscribe: subscription });

    await controller.subscribe(
      ACTOR,
      {} as never,
      {
        planId: 'plan_1',
        paymentMethodId: 'pm_row_1',
        couponCode: 'LAUNCH20',
        surface: 'business',
      } as never,
    );

    expect(calls[0]).toMatchObject({
      input: {
        planId: 'plan_1',
        paymentMethodId: 'pm_row_1',
        couponCode: 'LAUNCH20',
        surface: 'business',
      },
    });
  });

  it('treats a null payment method and coupon as absent', async () => {
    // `== null` rather than `=== undefined`: a client that sends `null` for "no
    // coupon" must not make the service look up a coupon called `null`.
    const { controller, calls } = controllerWith({ subscribe: subscription });

    await controller.subscribe(
      ACTOR,
      {} as never,
      {
        planId: 'plan_1',
        paymentMethodId: null,
        couponCode: null,
      } as never,
    );

    expect(calls[0]).toEqual({
      userId: ACTOR.id,
      input: { planId: 'plan_1', surface: 'checkout' },
    });
  });

  it('takes the region from the edge, and only a two-letter one', async () => {
    const { controller, calls } = controllerWith({ subscribe: subscription });

    await controller.subscribe(
      ACTOR,
      { geo: { country: 'PT' } } as never,
      {
        planId: 'plan_1',
      } as never,
    );
    await controller.subscribe(
      ACTOR,
      { geo: { country: 'PRT' } } as never,
      {
        planId: 'plan_1',
      } as never,
    );
    await controller.subscribe(ACTOR, { geo: {} } as never, { planId: 'plan_1' } as never);

    expect(calls[0]).toMatchObject({ region: 'PT' });
    // Not a country code, so no region rather than a wrong one.
    expect(calls[1]).not.toHaveProperty('region');
    expect(calls[2]).not.toHaveProperty('region');
  });

  it('namespaces the idempotency key before it can reach Stripe', async () => {
    // JEIGER's key is scoped to one route and Stripe's is global to the account.
    const { controller, calls } = controllerWith({ subscribe: subscription });

    await controller.subscribe(
      ACTOR,
      { headers: { 'idempotency-key': 'client-generated-1' } } as never,
      { planId: 'plan_1' } as never,
    );

    expect(calls[0]).toMatchObject({ idempotencyKey: 'subscribe:client-generated-1' });
  });

  it('reads the first value of a repeated header, and ignores an empty one', async () => {
    const { controller, calls } = controllerWith({ subscribe: subscription });

    await controller.subscribe(
      ACTOR,
      { headers: { 'idempotency-key': ['first', 'second'] } } as never,
      { planId: 'plan_1' } as never,
    );
    await controller.subscribe(
      ACTOR,
      { headers: { 'idempotency-key': '' } } as never,
      { planId: 'plan_1' } as never,
    );

    expect(calls[0]).toMatchObject({ idempotencyKey: 'subscribe:first' });
    expect(calls[1]).not.toHaveProperty('idempotencyKey');
  });

  it('translates a refusal rather than letting it become a 500', async () => {
    const { controller } = controllerWith({
      subscribe: () => {
        throw new SubscriptionRejectedError('already_subscribed', 'Already on that plan.');
      },
    });

    await expect(
      controller.subscribe(ACTOR, {} as never, { planId: 'plan_1' } as never),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('changing plan', () => {
  it('sends one verb for upgrade and downgrade, with the region', async () => {
    // The direction follows from the two prices, and how it is billed is
    // `billing.proration_behavior` — a policy, not a choice the request makes.
    const { controller, calls } = controllerWith({ changePlan: subscription });

    await controller.change(
      ACTOR,
      { geo: { country: 'GB' } } as never,
      { id: 'sub_1' } as never,
      { planId: 'plan_2' } as never,
    );

    expect(calls[0]).toEqual({
      userId: ACTOR.id,
      subscriptionId: 'sub_1',
      planId: 'plan_2',
      region: 'GB',
    });
  });

  it('translates a refusal', async () => {
    const { controller } = controllerWith({
      changePlan: () => {
        throw new SubscriptionRejectedError('same_plan', 'That is the current plan.');
      },
    });

    await expect(
      controller.change(
        ACTOR,
        {} as never,
        { id: 'sub_1' } as never,
        {
          planId: 'plan_1',
        } as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('cancelling', () => {
  it('accepts a reason from the catalogue', async () => {
    const { controller, calls } = controllerWith({ cancel: subscription });

    await controller.cancel(
      ACTOR,
      { id: 'sub_1' } as never,
      {
        reason: 'too_expensive',
      } as never,
    );

    expect(calls[0]).toMatchObject({
      userId: ACTOR.id,
      subscriptionId: 'sub_1',
      input: { reason: 'too_expensive' },
    });
  });

  it('refuses `other` with no comment, carrying fieldErrors a form can bind', async () => {
    // The cross-field rule lives in the contract, so the web client and the API
    // cannot disagree about it.
    const { controller, calls } = controllerWith({ cancel: subscription });

    await expect(
      controller.cancel(ACTOR, { id: 'sub_1' } as never, { reason: 'other' } as never),
    ).rejects.toMatchObject({
      status: 400,
      response: {
        message: 'That is not a cancellation this platform records.',
        fieldErrors: expect.arrayContaining([
          expect.objectContaining({ message: expect.any(String) }),
        ]),
      },
    });
    expect(calls).toEqual([]);
  });

  it('accepts `other` with a comment', async () => {
    const { controller, calls } = controllerWith({ cancel: subscription });

    await controller.cancel(
      ACTOR,
      { id: 'sub_1' } as never,
      {
        reason: 'other',
        comment: 'moving abroad',
      } as never,
    );

    expect(calls[0]).toMatchObject({ input: { reason: 'other', comment: 'moving abroad' } });
  });

  it('translates a refusal', async () => {
    const { controller } = controllerWith({
      cancel: () => {
        throw new SubscriptionRejectedError('not_found', 'No such subscription.');
      },
    });

    await expect(
      controller.cancel(ACTOR, { id: 'sub_1' } as never, { reason: 'too_expensive' } as never),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('snoozing and resuming', () => {
  it('passes the day count, bounded by the service', async () => {
    const { controller, calls } = controllerWith({ snooze: subscription });

    await controller.snooze(ACTOR, { id: 'sub_1' } as never, { days: 30 } as never);

    expect(calls[0]).toEqual({ userId: ACTOR.id, subscriptionId: 'sub_1', days: 30 });
  });

  it('resumes with nothing but the id', async () => {
    const { controller, calls } = controllerWith({ resume: subscription });

    await controller.resume(ACTOR, { id: 'sub_1' } as never);

    expect(calls[0]).toEqual({ userId: ACTOR.id, subscriptionId: 'sub_1' });
  });

  it('translates a snooze that is too long and a resume that cannot find the row', async () => {
    const { controller: long } = controllerWith({
      snooze: () => {
        throw new SubscriptionRejectedError('snooze_too_long', 'At most 60 days.');
      },
    });
    await expect(
      long.snooze(ACTOR, { id: 'sub_1' } as never, { days: 900 } as never),
    ).rejects.toBeInstanceOf(BadRequestException);

    const { controller: missing } = controllerWith({
      resume: () => {
        throw new SubscriptionRejectedError('not_found', 'gone');
      },
    });
    await expect(missing.resume(ACTOR, { id: 'sub_1' } as never)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('mapSubscriptionError', () => {
  it('passes anything that is not a subscription refusal straight through', async () => {
    const boom = new TypeError('nope');

    expect(mapSubscriptionError(boom)).toBe(boom);
    expect(mapSubscriptionError('a string')).toBe('a string');
  });

  it('maps a frozen account to 403 and an unconfigured deployment to 503', () => {
    // The first is about this account and the second about this installation,
    // and a client renders them completely differently.
    expect(
      mapSubscriptionError(new SubscriptionRejectedError('payments_frozen', 'Frozen.')),
    ).toBeInstanceOf(ForbiddenException);
    expect(
      mapSubscriptionError(new SubscriptionRejectedError('not_configured', 'No Stripe.')),
    ).toBeInstanceOf(ServiceUnavailableException);
  });

  it('maps a missing subscription to 404 and a duplicate to 409 with its reason', () => {
    expect(mapSubscriptionError(new SubscriptionRejectedError('not_found', 'gone'))).toBeInstanceOf(
      NotFoundException,
    );
    expect(
      mapSubscriptionError(new SubscriptionRejectedError('already_subscribed', 'on it')),
    ).toMatchObject({ status: 409, response: { reason: 'already_subscribed' } });
  });

  it.each([
    'unknown_plan',
    'not_sellable',
    'no_payment_method',
    'coupon',
    'same_plan',
    'snooze_too_long',
    'card_declined',
  ] as const)('maps %s to a 400 carrying the reason', (reason) => {
    // Machine-readable, which is what lets a checkout screen say "add a card"
    // rather than "something went wrong".
    expect(mapSubscriptionError(new SubscriptionRejectedError(reason, reason))).toMatchObject({
      status: 400,
      response: { reason },
    });
  });

  it('carries a detail when the refusal has one, and omits it otherwise', () => {
    expect(
      mapSubscriptionError(
        new SubscriptionRejectedError('card_declined', 'Declined.', 'insufficient_funds'),
      ),
    ).toMatchObject({ response: { detail: 'insufficient_funds' } });

    const plain = mapSubscriptionError(
      new SubscriptionRejectedError('coupon', 'That code has expired.'),
    ) as { response: Record<string, unknown> };
    expect(plain.response).not.toHaveProperty('detail');
  });
});
