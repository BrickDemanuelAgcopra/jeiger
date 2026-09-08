/**
 * The plan builder's boundary (`PLAN-1`, `PLAN-2`).
 *
 * `class-validator` checks the envelope — a legal slug, a catalogued audience —
 * while the plan body and the matrix are checked by the zod schemas the Super
 * Admin console validates against before it sends. What these tests establish
 * is that the two halves are actually wired: a body that `PlanInputSchema`
 * refuses must be a 400 rather than a row.
 */

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';

import {
  CreatePlanDto,
  GrantSubscriptionDto,
  ListPlansQueryDto,
  PlanIdParamDto,
  SetEntitlementsDto,
} from '../../../src/modules/entitlement/plans/dto/plans.dto.js';

async function messagesFor<T extends object>(
  Dto: new () => T,
  payload: unknown,
): Promise<string[]> {
  const dto = plainToInstance(Dto, payload);
  const errors = await validate(dto);
  return errors.flatMap((error) => Object.values(error.constraints ?? {}));
}

const VALID_PLAN = { name: 'Premium', interval: 'monthly' };

describe('CreatePlanDto', () => {
  it('accepts a catalogue-shaped slug, an audience and a valid body', async () => {
    expect(
      await messagesFor(CreatePlanDto, {
        slug: 'premium_plus',
        audience: 'consumer',
        plan: VALID_PLAN,
      }),
    ).toEqual([]);
  });

  it('refuses a slug that is not lower_snake_case', async () => {
    const messages = await messagesFor(CreatePlanDto, {
      slug: 'Premium Plus',
      audience: 'consumer',
      plan: VALID_PLAN,
    });
    expect(messages.join(' ')).toMatch(/lower_snake_case/u);
  });

  it('refuses an audience that is not one of the three', async () => {
    const messages = await messagesFor(CreatePlanDto, {
      slug: 'premium',
      audience: 'partner',
      plan: VALID_PLAN,
    });
    expect(messages).not.toEqual([]);
  });

  it('reports which field of the plan body was wrong, not just that it was', async () => {
    // The zod issues are lifted into the message, so a console can show the
    // administrator the row rather than "plan is not valid".
    const messages = await messagesFor(CreatePlanDto, {
      slug: 'premium',
      audience: 'consumer',
      plan: { name: 'Premium', interval: 'fortnightly' },
    });
    expect(messages.join(' ')).toMatch(/plan\.interval/u);
  });

  it('refuses an active plan with no price, as the schema’s own rule says', async () => {
    const messages = await messagesFor(CreatePlanDto, {
      slug: 'premium',
      audience: 'consumer',
      plan: { ...VALID_PLAN, status: 'active' },
    });
    expect(messages.join(' ')).toMatch(/price/u);
  });
});

describe('SetEntitlementsDto', () => {
  it('accepts an empty matrix — every seeded plan ships in that state', async () => {
    expect(await messagesFor(SetEntitlementsDto, { entitlements: [] })).toEqual([]);
  });

  it('accepts a boolean cell on a boolean key and a period on a quota key', async () => {
    expect(
      await messagesFor(SetEntitlementsDto, {
        entitlements: [
          { featureKey: 'event.create.date', value: true },
          { featureKey: 'dating.superswipe', value: { limit: 5, period: 'weekly' } },
        ],
      }),
    ).toEqual([]);
  });

  it('refuses a value whose shape does not match its key', async () => {
    const messages = await messagesFor(SetEntitlementsDto, {
      entitlements: [{ featureKey: 'event.create.date', value: { limit: 5, period: 'weekly' } }],
    });
    expect(messages).not.toEqual([]);
  });

  it('refuses the same feature key twice', async () => {
    const messages = await messagesFor(SetEntitlementsDto, {
      entitlements: [
        { featureKey: 'gift.send', value: true },
        { featureKey: 'gift.send', value: false },
      ],
    });
    expect(messages.join(' ')).toMatch(/at most once/u);
  });

  it('refuses a key that is not catalogued', async () => {
    const messages = await messagesFor(SetEntitlementsDto, {
      entitlements: [{ featureKey: 'dating.telepathy', value: true }],
    });
    expect(messages).not.toEqual([]);
  });
});

describe('GrantSubscriptionDto', () => {
  it('accepts a plan id and an entitling status', async () => {
    expect(
      await messagesFor(GrantSubscriptionDto, {
        planId: '11111111-1111-4111-8111-111111111111',
        status: 'active',
      }),
    ).toEqual([]);
  });

  it('refuses a status that is not one of the six', async () => {
    const messages = await messagesFor(GrantSubscriptionDto, {
      planId: '11111111-1111-4111-8111-111111111111',
      status: 'paid',
    });
    expect(messages).not.toEqual([]);
  });

  it('refuses an endsAt that is not an instant', async () => {
    const messages = await messagesFor(GrantSubscriptionDto, {
      planId: '11111111-1111-4111-8111-111111111111',
      status: 'active',
      endsAt: 'next Tuesday',
    });
    expect(messages).not.toEqual([]);
  });
});

describe('the parameter DTOs', () => {
  it('refuse an id that is not a uuid', async () => {
    expect(await messagesFor(PlanIdParamDto, { id: 'premium' })).not.toEqual([]);
  });

  it('allow the plan list to be unfiltered', async () => {
    expect(await messagesFor(ListPlansQueryDto, {})).toEqual([]);
  });

  it('refuse an audience filter that is not one of the three', async () => {
    expect(await messagesFor(ListPlansQueryDto, { audience: 'partner' })).not.toEqual([]);
  });
});
