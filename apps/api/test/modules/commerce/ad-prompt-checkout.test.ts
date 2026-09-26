/**
 * TASK-092i · the "remove ads" prompt reaches the checkout over HTTP.
 *
 * TASK-092g put `adPromptId` on the contracts' `CreateSubscriptionInputSchema`
 * and `LifetimePurchaseRequestSchema` and taught both services to attribute it,
 * but the two **DTOs** — what the global `ValidationPipe` actually applies —
 * never declared the field, and the controllers never passed it on. Under
 * `forbidNonWhitelisted` a checkout carrying a prompt was therefore a **400**,
 * and one without it could never be attributed: the integration suite called
 * the services directly, so nothing noticed. Building the first caller (P82b's
 * rule) is what found it.
 *
 * The live walk that proved the fix found a second, older defect on the same
 * two routes: `BillingService`'s own refusals (`not_configured`,
 * `payments_frozen`) were never mapped, so they reached the client as a 500.
 */

import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  CreateSubscriptionDto,
  LifetimePurchaseDto,
} from '../../../src/modules/commerce/dto/commerce.dto.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { BillingRejectedError } from '../../../src/modules/commerce/billing/billing.service.js';
import {
  MeSubscriptionsController,
  mapSubscriptionError,
} from '../../../src/modules/commerce/subscriptions/me-subscriptions.controller.js';

const PLAN = 'b0000000-0000-4000-8000-00000000000b';
const PROMPT = 'AbCdEfGhIjKlMnOpQrStUv';
const ACTOR = { id: 'a0000000-0000-4000-8000-00000000000a' } as unknown as Principal;

const errorsOf = <T extends object>(cls: new () => T, body: Record<string, unknown>): string[] =>
  validateSync(plainToInstance(cls, body), { whitelist: true, forbidNonWhitelisted: true }).map(
    (error) => error.property,
  );

describe.each([
  ['CreateSubscriptionDto', CreateSubscriptionDto],
  ['LifetimePurchaseDto', LifetimePurchaseDto],
] as const)('%s', (_name, dto) => {
  it('admits a prompt id under the global pipe’s whitelist', () => {
    expect(errorsOf(dto, { planId: PLAN, adPromptId: PROMPT })).toEqual([]);
    expect(errorsOf(dto, { planId: PLAN, adPromptId: null })).toEqual([]);
    expect(errorsOf(dto, { planId: PLAN })).toEqual([]);
  });

  it('refuses something that is not a prompt id by its shape', () => {
    expect(errorsOf(dto, { planId: PLAN, adPromptId: 'short' })).toEqual(['adPromptId']);
    expect(errorsOf(dto, { planId: PLAN, adPromptId: `${PROMPT}==` })).toEqual(['adPromptId']);
  });
});

/** A service fake recording what the controller hands it. */
const recorder = (): { calls: unknown[]; service: Record<string, unknown> } => {
  const calls: unknown[] = [];
  const service = {
    subscribe: async (args: unknown) => {
      calls.push(args);
      return { id: 'sub_1' };
    },
    purchase: async (args: unknown) => {
      calls.push(args);
      return { transactionId: 't', status: 'pending' };
    },
  };
  return { calls, service };
};

describe('the controller passes the prompt on', () => {
  it('to the subscription, and omits it when absent', async () => {
    const { calls, service } = recorder();
    const controller = new MeSubscriptionsController(service as never, service as never);

    await controller.subscribe(ACTOR, {} as never, { planId: PLAN, adPromptId: PROMPT } as never);
    await controller.subscribe(ACTOR, {} as never, { planId: PLAN, adPromptId: null } as never);

    expect(calls[0]).toMatchObject({ input: { planId: PLAN, adPromptId: PROMPT } });
    expect((calls[1] as { input: object }).input).not.toHaveProperty('adPromptId');
  });

  it('to the lifetime purchase', async () => {
    const { calls, service } = recorder();
    const controller = new MeSubscriptionsController(service as never, service as never);

    await controller.buyLifetime(ACTOR, {} as never, { planId: PLAN, adPromptId: PROMPT } as never);

    expect(calls[0]).toMatchObject({ request: { planId: PLAN, adPromptId: PROMPT } });
  });
});

describe('a billing refusal on the checkout routes', () => {
  it('is the billing layer’s status, not a 500', () => {
    // Found by the TASK-092i live walk: a deployment without Stripe answered
    // `POST /me/lifetime-purchases` with 500 `internal_error`.
    expect(
      mapSubscriptionError(new BillingRejectedError('not_configured', 'No payments yet.')),
    ).toBeInstanceOf(ServiceUnavailableException);
    expect(
      mapSubscriptionError(new BillingRejectedError('payments_frozen', 'Frozen.')),
    ).toBeInstanceOf(ForbiddenException);
  });
});
