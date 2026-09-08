/**
 * `@Requires()` through a real HTTP round trip (`PLAN-2`, PDD §6).
 *
 * This is the P14 acceptance criterion "**a controller with `@Requires` returns
 * 403 `{reason:'plan', upgradePath}` for a Free user**", and it is asserted
 * against a real Nest router, the real exception filter and the real
 * interceptor — because the thing under test is not the resolver (that has its
 * own tests) but the wiring: does the reason survive the trip out, and does the
 * consumed allowance come back when the handler fails.
 *
 * The resolver itself is a fake. A real one would need PostgreSQL, Redis and a
 * seeded plan catalogue to answer a question the resolver's own suite already
 * covers exhaustively; what has to be real here is everything *between* the
 * decorator and the response body.
 */

import {
  Controller,
  Get,
  Module,
  Post,
  VersioningType,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Decision, FeatureKey } from '@jeiger/contracts';

import { AllExceptionsFilter } from '../../../src/common/filters/all-exceptions.filter.js';
import { Entitlement } from '../../../src/modules/entitlement/can/entitlement.decorator.js';
import { EntitlementInterceptor } from '../../../src/modules/entitlement/can/entitlement.interceptor.js';
import { EntitlementResolver } from '../../../src/modules/entitlement/can/entitlement-resolver.service.js';
import { Requires } from '../../../src/modules/entitlement/can/requires.decorator.js';
import { RequiresGuard } from '../../../src/modules/entitlement/can/requires.guard.js';
import type { QuotaRequest } from '../../../src/modules/entitlement/quota/quota.service.js';

/**
 * The resolver, faked.
 *
 * `decide` is what the guard calls; `released` records the compensation the
 * interceptor performs, which is the second half of what this file exists to
 * prove.
 */
class FakeResolver {
  decision: Decision = { allowed: true };
  consumed: QuotaRequest | undefined;
  readonly asked: FeatureKey[] = [];
  readonly released: QuotaRequest[] = [];

  async decide(
    _context: unknown,
    featureKey: FeatureKey,
  ): Promise<{ decision: Decision; consumed?: QuotaRequest }> {
    this.asked.push(featureKey);
    return this.consumed === undefined
      ? { decision: this.decision }
      : { decision: this.decision, consumed: this.consumed };
  }

  async release(request_: QuotaRequest): Promise<void> {
    this.released.push(request_);
  }
}

/** A controller shaped like the ones P15 onward will write. */
@Controller({ path: 'events', version: '1' })
class GatedController {
  @Post('date')
  @Requires('event.create.date')
  create(): { created: true } {
    return { created: true };
  }

  @Post('superswipe')
  @Requires('dating.superswipe')
  swipe(@Entitlement() decision: Decision): { decision: Decision } {
    return { decision };
  }

  @Post('boom')
  @Requires('dating.superswipe')
  boom(): never {
    throw new Error('the handler failed after the quota was spent');
  }

  /** No `@Requires()`: the guard is attached but must not gate it. */
  @Get('open')
  open(): { ok: true } {
    return { ok: true };
  }
}

@Module({
  controllers: [GatedController],
  providers: [
    RequiresGuard,
    EntitlementInterceptor,
    { provide: EntitlementResolver, useValue: {} },
  ],
})
class GatedModule {}

const SUPERSWIPE: QuotaRequest = {
  userId: '11111111-1111-4111-8111-111111111111',
  featureKey: 'dating.superswipe',
  limit: 3,
  period: 'weekly',
};

let app: INestApplication;
let server: Parameters<typeof request>[0];
let resolver: FakeResolver;

beforeEach(async () => {
  resolver = new FakeResolver();

  const moduleRef = await Test.createTestingModule({ imports: [GatedModule] })
    .overrideProvider(EntitlementResolver)
    .useValue(resolver)
    .compile();

  app = moduleRef.createNestApplication();
  // The real filter, so the 403 body is the one a client actually receives.
  app.useGlobalFilters(new AllExceptionsFilter());
  // The same prefix and versioning `createApp` installs, including the leading
  // slash — see the note in `bootstrap.ts` about Express 5 mount paths.
  app.setGlobalPrefix('/api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });
  await app.init();

  server = app.getHttpServer() as Parameters<typeof request>[0];
});

afterEach(async () => {
  await app.close();
});

describe('@Requires — the acceptance criterion', () => {
  it('answers 403 with reason "plan" and the upgrade path for a Free user', async () => {
    resolver.decision = { allowed: false, reason: 'plan', upgradePath: 'premium' };

    const response = await request(server).post('/api/v1/events/date').expect(403);

    expect(response.body).toMatchObject({
      code: 'forbidden',
      details: { reason: 'plan', upgradePath: 'premium' },
    });
    expect(resolver.asked).toEqual(['event.create.date']);
  });

  it('omits the upgrade path when nothing on sale grants the capability', async () => {
    // The shipped state: `entitlements` is empty, so the denial names no plan.
    resolver.decision = { allowed: false, reason: 'plan' };

    const response = await request(server).post('/api/v1/events/date').expect(403);

    expect(response.body.details).toEqual({ reason: 'plan' });
  });

  it('carries the reset time out on a quota refusal', async () => {
    resolver.decision = {
      allowed: false,
      reason: 'quota',
      resetsAt: '2026-09-14T00:00:00.000Z',
    };

    const response = await request(server).post('/api/v1/events/superswipe').expect(403);

    expect(response.body.details).toEqual({
      reason: 'quota',
      resetsAt: '2026-09-14T00:00:00.000Z',
    });
  });

  it.each(['flag', 'geo', 'mode', 'role'] as const)(
    'carries reason "%s" out with nothing else attached',
    async (reason) => {
      resolver.decision = { allowed: false, reason };

      const response = await request(server).post('/api/v1/events/date').expect(403);
      expect(response.body.details).toEqual({ reason });
    },
  );

  it('lets an allowed request through', async () => {
    const response = await request(server).post('/api/v1/events/date').expect(201);
    expect(response.body).toEqual({ created: true });
  });

  it('does not gate a route with no @Requires(), even though the guard is attached', async () => {
    resolver.decision = { allowed: false, reason: 'plan' };
    await request(server).get('/api/v1/events/open').expect(200);
    expect(resolver.asked).toEqual([]);
  });
});

describe('@Requires — the interceptor', () => {
  it('reports the remaining allowance in headers', async () => {
    resolver.decision = {
      allowed: true,
      entitlement: { limit: 3, remaining: 2, resetsAt: '2026-09-14T00:00:00.000Z' },
    };

    const response = await request(server).post('/api/v1/events/superswipe').expect(201);

    expect(response.headers['x-quota-limit']).toBe('3');
    expect(response.headers['x-quota-remaining']).toBe('2');
    expect(response.headers['x-quota-reset']).toBe('2026-09-14T00:00:00.000Z');
  });

  it('emits no quota headers for an unmetered grant', async () => {
    resolver.decision = { allowed: true };

    const response = await request(server).post('/api/v1/events/date').expect(201);

    expect(response.headers['x-quota-limit']).toBeUndefined();
    expect(response.headers['x-quota-remaining']).toBeUndefined();
  });

  it('releases the consumed allowance when the handler throws', async () => {
    // The whole reason `@Requires()` attaches an interceptor as well as a
    // guard: step 6 has to spend before the handler runs, so a handler that
    // fails must not have charged the user a SuperSwipe.
    resolver.decision = {
      allowed: true,
      entitlement: { limit: 3, remaining: 2, resetsAt: '2026-09-14T00:00:00.000Z' },
    };
    resolver.consumed = SUPERSWIPE;

    await request(server).post('/api/v1/events/boom').expect(500);

    // The release is fired without being awaited, so the error is not delayed
    // by a compensating write; one tick is enough for it to have run.
    await Promise.resolve();
    expect(resolver.released).toEqual([SUPERSWIPE]);
  });

  it('does not release when the handler succeeds', async () => {
    resolver.decision = { allowed: true };
    resolver.consumed = SUPERSWIPE;

    await request(server).post('/api/v1/events/superswipe').expect(201);
    expect(resolver.released).toEqual([]);
  });

  it('does not release for a refused request — nothing was spent', async () => {
    resolver.decision = { allowed: false, reason: 'quota' };
    resolver.consumed = SUPERSWIPE;

    await request(server).post('/api/v1/events/superswipe').expect(403);
    expect(resolver.released).toEqual([]);
  });
});

describe('@Entitlement()', () => {
  it('hands the handler the decision the guard already resolved', async () => {
    resolver.decision = {
      allowed: true,
      entitlement: { limit: 3, remaining: 1, resetsAt: '2026-09-14T00:00:00.000Z' },
    };

    const response = await request(server).post('/api/v1/events/superswipe').expect(201);

    expect(response.body.decision).toEqual(resolver.decision);
    // Resolved once, not twice — a second resolve would be a second consume.
    expect(resolver.asked).toEqual(['dating.superswipe']);
  });
});

describe('@Requires — decoration-time validation', () => {
  it('refuses a key that is not catalogued', () => {
    // A typo would otherwise produce a route gated by a capability nobody can
    // hold, which reads as "locked down" and is in fact "unreachable".
    expect(() => Requires('dating.telepathy' as FeatureKey)).toThrow(
      /not a catalogued feature key/u,
    );
  });
});
