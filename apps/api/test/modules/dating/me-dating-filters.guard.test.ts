/**
 * The task's "premium deny for Free" acceptance, through the real router,
 * guard, interceptor and exception filter (the `requires.guard.test.ts`
 * harness): `PUT /me/dating/filters/advanced` answers 403 `{ reason: 'plan',
 * upgradePath }` to an account whose matrix does not grant
 * `filters.advanced`, before any body is read; the basic route beside it is
 * not gated; a granted account reaches the service.
 */

import { Module, VersioningType, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Decision, FeatureKey } from '@jeiger/contracts';

import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { MeDatingFiltersController } from '../../../src/modules/dating/preferences/me-dating-filters.controller.js';
import { DatingFiltersService } from '../../../src/modules/dating/preferences/dating-filters.service.js';
import { EntitlementInterceptor } from '../../../src/modules/entitlement/can/entitlement.interceptor.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import { RequiresGuard } from '../../../src/modules/entitlement/can/requires.guard.js';

class FakeResolver {
  decision: Decision = { allowed: true };
  readonly asked: FeatureKey[] = [];

  async decide(_context: unknown, featureKey: FeatureKey): Promise<{ decision: Decision }> {
    this.asked.push(featureKey);
    return { decision: this.decision };
  }

  async release(): Promise<void> {}
}

class FakeFilters {
  readonly saved: { route: string; body: unknown }[] = [];

  async view(): Promise<unknown> {
    return { ok: true };
  }

  async saveBasic(_actor: unknown, body: unknown): Promise<unknown> {
    this.saved.push({ route: 'basic', body });
    return { ok: true };
  }

  async saveAdvanced(_actor: unknown, body: unknown): Promise<unknown> {
    this.saved.push({ route: 'advanced', body });
    return { ok: true };
  }
}

@Module({
  controllers: [MeDatingFiltersController],
  providers: [
    RequiresGuard,
    EntitlementInterceptor,
    { provide: EntitlementResolver, useValue: {} },
    { provide: DatingFiltersService, useValue: {} },
  ],
})
class HarnessModule {}

let app: INestApplication;
let server: Parameters<typeof request>[0];
let resolver: FakeResolver;
let filters: FakeFilters;

beforeEach(async () => {
  resolver = new FakeResolver();
  filters = new FakeFilters();
  const moduleRef = await Test.createTestingModule({ imports: [HarnessModule] })
    .overrideProvider(EntitlementResolver)
    .useValue(resolver)
    .overrideProvider(DatingFiltersService)
    .useValue(filters)
    .compile();

  app = moduleRef.createNestApplication();
  app.useGlobalFilters(new AllExceptionsFilter());
  app.setGlobalPrefix('/api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  // The principal the global guard would have put on the request.
  app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
    req.user = { id: '11111111-1111-4111-8111-111111111111', userType: 'consumer', roles: [] };
    next();
  });
  await app.init();
  server = app.getHttpServer() as Parameters<typeof request>[0];
});

afterEach(async () => {
  await app.close();
});

const basic = {
  ageMin: 25,
  ageMax: 35,
  distanceKm: 40,
  verifiedOnly: false,
  languages: [],
  similarInterests: false,
  showOthersWhenExhausted: false,
};

describe('PUT /me/dating/filters/advanced', () => {
  it('answers 403 with reason "plan" and the upgrade path for a Free user, and never reaches the service', async () => {
    resolver.decision = {
      allowed: false,
      reason: 'plan',
      upgradePath: '/plans?feature=filters.advanced',
    };

    const response = await request(server)
      .put('/api/v1/me/dating/filters/advanced')
      .send({ filters: { drinking: ['never'] } });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      details: { reason: 'plan', upgradePath: '/plans?feature=filters.advanced' },
    });
    expect(resolver.asked).toEqual(['filters.advanced']);
    expect(filters.saved).toEqual([]);
  });

  it('reaches the service for an account the matrix grants', async () => {
    const response = await request(server)
      .put('/api/v1/me/dating/filters/advanced')
      .send({ filters: { drinking: ['never'] } });

    expect(response.status).toBe(200);
    expect(filters.saved).toEqual([{ route: 'advanced', body: { drinking: ['never'] } }]);
  });
});

describe('PUT /me/dating/filters', () => {
  it('is not gated: a Free user saves basic filters without the resolver being asked', async () => {
    resolver.decision = { allowed: false, reason: 'plan' };

    const response = await request(server).put('/api/v1/me/dating/filters').send(basic);

    expect(response.status).toBe(200);
    expect(resolver.asked).toEqual([]);
    expect(filters.saved).toEqual([{ route: 'basic', body: basic }]);
  });
});
