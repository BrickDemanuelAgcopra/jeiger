/**
 * `GET /me/can` — the batch gate (`PLAN-2`, PDD §6, §14).
 *
 * Two properties, and the second is the one worth a test of its own.
 *
 * **It answers exactly what was asked.** A screen looks its keys up by name, so
 * a response that silently dropped or renamed one would be a control that never
 * renders with no error anywhere.
 *
 * **It never consumes.** `canAll` does not take the consume option, so this is a
 * property of the resolver's method rather than of the call site — but the call
 * site is where somebody would eventually add one, so it is asserted here too.
 */

import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import type { Decision, FeatureKey } from '@jeiger/contracts';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { CanQueryDto } from '../../../src/modules/entitlement/can/dto/can.dto.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import { MeCanController } from '../../../src/modules/entitlement/can/me-can.controller.js';

class FakeResolver {
  readonly calls: { context: unknown; keys: readonly FeatureKey[] }[] = [];
  consumeCalls = 0;

  async canAll(
    context: unknown,
    keys: readonly FeatureKey[],
  ): Promise<Partial<Record<FeatureKey, Decision>>> {
    this.calls.push({ context, keys });
    return Object.fromEntries(keys.map((key) => [key, { allowed: true }]));
  }

  async decide(): Promise<never> {
    this.consumeCalls += 1;
    throw new Error('the batch endpoint must never consume');
  }
}

async function controllerWith(resolver: FakeResolver): Promise<MeCanController> {
  const moduleRef = await Test.createTestingModule({
    controllers: [MeCanController],
    providers: [{ provide: EntitlementResolver, useValue: resolver }],
  }).compile();

  return moduleRef.get(MeCanController);
}

describe('MeCanController', () => {
  it('answers one decision per requested key', async () => {
    const resolver = new FakeResolver();
    const controller = await controllerWith(resolver);

    const response = await controller.can({} as never, {
      keys: ['gift.send', 'event.create.date'],
    });

    expect(Object.keys(response.decisions)).toEqual(['gift.send', 'event.create.date']);
  });

  it('builds the context from the request, never from the query', async () => {
    // Accepting country or plan as a parameter would let anyone unlock a
    // regionally- or plan-gated capability by asking for it.
    const resolver = new FakeResolver();
    const controller = await controllerWith(resolver);

    await controller.can(
      {
        user: { id: 'user-1', userType: 'business', roles: ['business.owner'] },
        geo: { country: 'DE', city: 'Berlin' },
        ageYears: 31,
      } as never,
      { keys: ['raq'] },
    );

    expect(resolver.calls[0]?.context).toEqual({
      userId: 'user-1',
      audience: 'business',
      roles: ['business.owner'],
      country: 'DE',
      city: 'Berlin',
      ageYears: 31,
    });
  });

  it('never reaches the consuming path', async () => {
    const resolver = new FakeResolver();
    const controller = await controllerWith(resolver);

    await controller.can({} as never, { keys: ['dating.superswipe'] });
    expect(resolver.consumeCalls).toBe(0);
  });
});

async function errorsFor(query: unknown): Promise<string[]> {
  const dto = plainToInstance(CanQueryDto, query);
  const errors = await validate(dto);
  return errors.flatMap((error) => Object.values(error.constraints ?? {}));
}

describe('CanQueryDto', () => {
  it('accepts a repeated parameter', async () => {
    expect(await errorsFor({ keys: ['gift.send', 'badges'] })).toEqual([]);
  });

  it('normalises a single ?keys=x into a one-element list', async () => {
    // Express gives a single parameter as a string; a client asking about one
    // capability must not behave differently from one asking about two.
    const dto = plainToInstance(CanQueryDto, { keys: 'gift.send' });
    expect(dto.keys).toEqual(['gift.send']);
    expect(await validate(dto)).toEqual([]);
  });

  it('refuses a key that is not catalogued', async () => {
    const errors = await errorsFor({ keys: ['dating.telepathy'] });
    expect(errors.join(' ')).toMatch(/catalogued feature keys/u);
  });

  it('refuses an empty request', async () => {
    expect(await errorsFor({ keys: [] })).not.toEqual([]);
  });

  it('refuses more than the fifty CanQuerySchema allows', async () => {
    // The same ceiling the client SDK chunks against, so a full-catalogue
    // request from the SDK is never rejected as too large.
    const keys = Array.from({ length: 51 }, () => 'gift.send');
    expect(await errorsFor({ keys })).not.toEqual([]);
  });
});
