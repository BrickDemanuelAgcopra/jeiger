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
 *
 * **`businessId` is honoured for a member, and only for one** (ADR-176 §3,
 * TASK-198b): the exact permission is the key's route permission, a stranger
 * and a member of another business get their own answer.
 */

import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import type { Decision, FeatureKey } from '@jeiger/contracts';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { RbacService } from '../../../src/modules/config/rbac/rbac.service.js';
import { BUSINESS_SUBJECTS } from '../../../src/modules/entitlement/can/business-subject.js';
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

  readonly single: { context: Record<string, unknown>; key: FeatureKey; options: unknown }[] = [];

  async can(
    context: Record<string, unknown>,
    key: FeatureKey,
    options: unknown,
  ): Promise<Decision> {
    this.single.push({ context, key, options });
    return { allowed: true };
  }

  async decide(): Promise<never> {
    this.consumeCalls += 1;
    throw new Error('the batch endpoint must never consume');
  }
}

const SHOP = '0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';
const OTHER_SHOP = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const OWNER = 'owner-1';

/** Scoped grants as `RbacService.can` answers them: `user → businessId → permissions`. */
class FakeRbac {
  readonly asked: { userId: string; permission: string; scopeId: string | undefined }[] = [];
  constructor(private readonly grants: Record<string, Record<string, readonly string[]>> = {}) {}

  async can(userId: string, permission: string, scopeId?: string): Promise<boolean> {
    this.asked.push({ userId, permission, scopeId });
    if (scopeId === undefined) return false;
    return this.grants[userId]?.[scopeId]?.includes(permission) ?? false;
  }
}

class FakeSubjects {
  reads = 0;
  async subjectOf(businessId: string) {
    this.reads += 1;
    return businessId === SHOP ? { ownerUserId: OWNER, categoryIds: ['restaurant'] } : undefined;
  }
}

async function controllerWith(
  resolver: FakeResolver,
  rbac: FakeRbac = new FakeRbac(),
  subjects: FakeSubjects = new FakeSubjects(),
): Promise<MeCanController> {
  const moduleRef = await Test.createTestingModule({
    controllers: [MeCanController],
    providers: [
      { provide: EntitlementResolver, useValue: resolver },
      { provide: RbacService, useValue: rbac },
      { provide: BUSINESS_SUBJECTS, useValue: subjects },
    ],
  }).compile();

  return moduleRef.get(MeCanController);
}

const HOST = { user: { id: 'host-1', userType: 'consumer', roles: ['business.restaurant_host'] } };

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

describe('GET /me/can?businessId= (ADR-176 §3)', () => {
  it('answers a key from the business for a member holding its route permission', async () => {
    const resolver = new FakeResolver();
    const rbac = new FakeRbac({ 'host-1': { [SHOP]: ['permission.reservation.manage'] } });
    const controller = await controllerWith(resolver, rbac);

    await controller.can(HOST as never, { keys: ['reservations'], businessId: SHOP });

    expect(resolver.single[0]?.context).toMatchObject({
      userId: 'host-1',
      planHolder: { userId: OWNER },
      categoryIds: ['restaurant'],
    });
    expect(resolver.single[0]?.options).toEqual({ consume: false });
    // The exact permission, at the exact business.
    expect(rbac.asked).toEqual([
      { userId: 'host-1', permission: 'permission.reservation.manage', scopeId: SHOP },
    ]);
  });

  it('gives a stranger their own answer', async () => {
    const resolver = new FakeResolver();
    const subjects = new FakeSubjects();
    const controller = await controllerWith(resolver, new FakeRbac(), subjects);

    await controller.can(HOST as never, { keys: ['reservations'], businessId: SHOP });

    expect(resolver.single[0]?.context).not.toHaveProperty('planHolder');
    expect(resolver.single[0]?.context).not.toHaveProperty('categoryIds');
    expect(subjects.reads).toBe(0);
  });

  it('gives a member of another business their own answer', async () => {
    const resolver = new FakeResolver();
    const rbac = new FakeRbac({ 'host-1': { [OTHER_SHOP]: ['permission.reservation.manage'] } });
    const controller = await controllerWith(resolver, rbac);

    await controller.can(HOST as never, { keys: ['reservations'], businessId: SHOP });

    expect(resolver.single[0]?.context).not.toHaveProperty('planHolder');
  });

  it('does not honour a permission only another key’s routes require', async () => {
    // A Marketing member may not read the reservation book's plan through the
    // business: `reservations` routes require `permission.reservation.manage`.
    const resolver = new FakeResolver();
    const rbac = new FakeRbac({ 'host-1': { [SHOP]: ['permission.marketing.manage'] } });
    const controller = await controllerWith(resolver, rbac);

    await controller.can(HOST as never, { keys: ['reservations', 'portfolio'], businessId: SHOP });

    expect(resolver.single.find((call) => call.key === 'reservations')?.context).not.toHaveProperty(
      'planHolder',
    );
    expect(resolver.single.find((call) => call.key === 'portfolio')?.context).toMatchObject({
      planHolder: { userId: OWNER },
    });
  });

  it('keeps a key no business route gates as the caller’s, and reads the listing once', async () => {
    const resolver = new FakeResolver();
    const subjects = new FakeSubjects();
    const rbac = new FakeRbac({ 'host-1': { [SHOP]: ['permission.reservation.manage'] } });
    const controller = await controllerWith(resolver, rbac, subjects);

    await controller.can(HOST as never, {
      keys: ['gift.send', 'reservations', 'kiosk', 'guest_manager'],
      businessId: SHOP,
    });

    expect(resolver.single[0]?.context).not.toHaveProperty('planHolder');
    expect(resolver.single.slice(1).every((call) => 'planHolder' in call.context)).toBe(true);
    expect(subjects.reads).toBe(1);
  });

  it('answers a listing that does not exist as an ownerless one', async () => {
    const resolver = new FakeResolver();
    const rbac = new FakeRbac({ 'host-1': { [OTHER_SHOP]: ['permission.reservation.manage'] } });
    const controller = await controllerWith(resolver, rbac);

    await controller.can(HOST as never, { keys: ['reservations'], businessId: OTHER_SHOP });

    expect(resolver.single[0]?.context).toMatchObject({
      planHolder: { userId: null },
      categoryIds: [],
    });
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

  it('takes an optional businessId, and only a UUID', async () => {
    expect(await errorsFor({ keys: ['raq'], businessId: SHOP })).toEqual([]);
    expect(await errorsFor({ keys: ['raq'], businessId: 'shop-1' })).not.toEqual([]);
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
