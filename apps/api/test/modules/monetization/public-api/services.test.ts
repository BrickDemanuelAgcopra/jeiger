/**
 * The public API's services, arm by arm (P91 · `MON-3`).
 *
 * `portal.test.ts` walks the happy paths over a stateful fake; this file
 * holds the refusals and fallbacks each service states:
 *
 * - **Applications and tiers** refuse a missing row, a wrong state, a slug
 *   another tier holds, a version not served — and let an application keep
 *   the retired tier and the version it already has.
 * - **Access** is `can('api.access')` asked of the listing owner, and every
 *   way it cannot be asked (no listing, unpublished, no owner, a throw) is
 *   "not allowed" at `plan`; its cache is only ever slower when Redis fails.
 * - **Announcements** never fail the thing they announce, and a business with
 *   no billing member is logged rather than messaged.
 * - **Data rights** detach the person and keep the business's rows.
 */

import { describe, expect, it, vi } from 'vitest';

import { ApiAccessService } from '../../../../src/modules/monetization/public-api/access/api-access.service.js';
import { ApplicationService } from '../../../../src/modules/monetization/public-api/applications/application.service.js';
import {
  ApiBillingAnnouncer,
  formatMinor,
} from '../../../../src/modules/monetization/public-api/billing/api-billing.announcer.js';
import { ApiPlanService } from '../../../../src/modules/monetization/public-api/plans/api-plan.service.js';
import { PublicApiDataRightsContributor } from '../../../../src/modules/monetization/public-api/public-api-data-rights.contributor.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import type { ApiInvoiceRow } from '../../../../src/modules/monetization/public-api/public-api.types.js';
import { UsageReadService } from '../../../../src/modules/monetization/public-api/usage/usage-read.service.js';
import { monthRow } from './support/billing-fakes.js';
import {
  ACTOR,
  APPLICATION,
  BUSINESS,
  DEFAULT_CONFIG,
  OTHER_BUSINESS,
  PLAN,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';
import { argOf } from '../support/mock-args.js';
import { businessOwner } from '../../../../src/modules/monetization/public-api/public-api.owner.js';

async function reasonOf(work: Promise<unknown>): Promise<string> {
  const error = await work.catch((caught: unknown) => caught);
  if (error instanceof PublicApiRejectedError) return error.reason;
  throw new Error(`expected a refusal, got ${String(error)}`);
}

const AT = new Date('2026-09-01T00:00:00.000Z');

/* -------------------------------------------------------------- applications */

function buildApplicationService(allowed = true) {
  const manager = {};
  const store = {
    applicationsOf: vi.fn(async () => [applicationRow()]),
    findApplication: vi.fn(
      async () => applicationRow() as ReturnType<typeof applicationRow> | null,
    ),
    findPlan: vi.fn(async () => planRow() as ReturnType<typeof planRow> | null),
    transaction: vi.fn(async (work: (m: object) => Promise<unknown>) => work(manager)),
    lockScope: vi.fn(async () => undefined),
    countApplications: vi.fn(async () => 0),
    insertApplication: vi.fn(async () => applicationRow()),
    lockApplication: vi.fn(
      async () => applicationRow() as ReturnType<typeof applicationRow> | null,
    ),
    updateApplication: vi.fn(async () => applicationRow({ name: 'Renamed' })),
    setApplicationStatus: vi.fn(async () => applicationRow({ status: 'suspended' })),
  };
  const access = {
    decide: vi.fn(async () =>
      allowed ? { allowed: true, country: 'GB' } : { allowed: false, reason: 'flag' },
    ),
  };
  const audit = { record: vi.fn(async () => undefined) };
  const service = new ApplicationService(
    store as never,
    access as never,
    fakeConfig({ ...DEFAULT_CONFIG }),
    audit as never,
  );
  return { service, store, audit, manager };
}

describe('ApplicationService', () => {
  const INPUT = { name: 'Sync', description: null, apiPlanId: PLAN, apiVersion: '1' };

  it('lists a business’s applications on the wire', async () => {
    const h = buildApplicationService();
    expect((await h.service.list(businessOwner(BUSINESS)))[0]?.id).toBe(APPLICATION);
  });

  it('refuses without access, carrying no upgrade path when none was given', async () => {
    const h = buildApplicationService(false);
    const error = await h.service
      .create(businessOwner(BUSINESS), INPUT, ACTOR)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicApiRejectedError);
    expect((error as PublicApiRejectedError).details).toEqual({ denied: 'flag' });
  });

  it('refuses a missing tier and a full business', async () => {
    const h = buildApplicationService();
    h.store.findPlan.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.create(businessOwner(BUSINESS), INPUT, ACTOR))).toBe(
      'plan_unavailable',
    );
    h.store.countApplications.mockResolvedValueOnce(2);
    const error = await h.service
      .create(businessOwner(BUSINESS), INPUT, ACTOR)
      .catch((caught: unknown) => caught);
    expect((error as PublicApiRejectedError).reason).toBe('limit_reached');
    expect((error as PublicApiRejectedError).details).toEqual({ max: 2 });
  });

  it('creates under the business’s lock with the actor', async () => {
    const h = buildApplicationService();
    await h.service.create(businessOwner(BUSINESS), INPUT, ACTOR);
    expect(h.store.lockScope).toHaveBeenCalledWith(
      `api-applications:business:${BUSINESS}`,
      h.manager,
    );
    expect(argOf(h.store.insertApplication, 0)).toMatchObject({ createdBy: ACTOR });
  });

  it('keeps the tier and version it already has without re-checking them', async () => {
    const h = buildApplicationService();
    h.store.findPlan.mockResolvedValue(planRow({ status: 'retired' }));
    const updated = await h.service.update(businessOwner(BUSINESS), APPLICATION, INPUT);
    expect(updated.name).toBe('Renamed');
    expect(h.store.findPlan).not.toHaveBeenCalled();
  });

  it('checks a new tier and a new version on update', async () => {
    const h = buildApplicationService();
    h.store.findPlan.mockResolvedValueOnce(planRow({ status: 'retired' }));
    expect(
      await reasonOf(
        h.service.update(businessOwner(BUSINESS), APPLICATION, { ...INPUT, apiPlanId: 'other' }),
      ),
    ).toBe('plan_unavailable');
    expect(
      await reasonOf(
        h.service.update(businessOwner(BUSINESS), APPLICATION, { ...INPUT, apiVersion: '9' }),
      ),
    ).toBe('version_unsupported');
  });

  it('answers another business’s application, or one gone under the lock, as not found', async () => {
    const h = buildApplicationService();
    expect(
      await reasonOf(h.service.update(businessOwner(OTHER_BUSINESS), APPLICATION, INPUT)),
    ).toBe('not_found');
    h.store.lockApplication.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.update(businessOwner(BUSINESS), APPLICATION, INPUT))).toBe(
      'not_found',
    );
  });

  it('suspends an active application with an audit, and refuses a second suspension', async () => {
    const h = buildApplicationService();
    expect((await h.service.suspend(APPLICATION, 'abuse', ACTOR, AT)).status).toBe('suspended');
    expect(h.store.setApplicationStatus).toHaveBeenCalledWith(
      APPLICATION,
      { reason: 'abuse', at: AT },
      h.manager,
    );
    expect(h.audit.record).toHaveBeenCalledOnce();
    h.store.lockApplication.mockResolvedValueOnce(applicationRow({ status: 'suspended' }));
    expect(await reasonOf(h.service.suspend(APPLICATION, 'x', ACTOR))).toBe('wrong_state');
    h.store.lockApplication.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.suspend(APPLICATION, 'x', ACTOR))).toBe('not_found');
  });

  it('reinstates only a suspended application', async () => {
    const h = buildApplicationService();
    expect(await reasonOf(h.service.reinstate(APPLICATION, ACTOR))).toBe('wrong_state');
    h.store.lockApplication.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.reinstate(APPLICATION, ACTOR))).toBe('not_found');
    h.store.lockApplication.mockResolvedValueOnce(
      applicationRow({ status: 'suspended', suspendedReason: 'abuse' }),
    );
    h.store.setApplicationStatus.mockResolvedValueOnce(applicationRow());
    expect((await h.service.reinstate(APPLICATION, ACTOR)).status).toBe('active');
    expect(h.store.setApplicationStatus).toHaveBeenLastCalledWith(APPLICATION, null, h.manager);
    expect(h.audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ before: { status: 'suspended', reason: 'abuse' } }),
      h.manager,
    );
  });
});

/* --------------------------------------------------------------------- tiers */

function buildApiPlanService() {
  const manager = {};
  const store = {
    listPlans: vi.fn(async () => [planRow()]),
    findPlan: vi.fn(async () => planRow() as ReturnType<typeof planRow> | null),
    findPlanBySlug: vi.fn(async () => null as ReturnType<typeof planRow> | null),
    transaction: vi.fn(async (work: (m: object) => Promise<unknown>) => work(manager)),
    insertPlan: vi.fn(async () => planRow()),
    lockPlan: vi.fn(async () => planRow() as ReturnType<typeof planRow> | null),
    updatePlan: vi.fn(async () => planRow({ name: 'New' })),
    setPlanStatus: vi.fn(async () => planRow()),
  };
  const audit = { record: vi.fn(async () => undefined) };
  return { service: new ApiPlanService(store as never, audit as never), store, audit };
}

describe('ApiPlanService', () => {
  const INPUT = {
    slug: 'base',
    name: 'Base',
    description: null,
    includedCallsPerMonth: 1000,
    rateLimitPerMinute: 60,
    scopes: ['places:read' as const],
    fields: { places: ['name'] },
    priceMinor: 0,
    currency: 'USD' as const,
  };

  it('lists every tier or those on sale', async () => {
    const h = buildApiPlanService();
    expect((await h.service.list('draft'))[0]).toHaveProperty('createdAt');
    expect(h.store.listPlans).toHaveBeenCalledWith('draft');
    expect((await h.service.onSale())[0]).not.toHaveProperty('createdAt');
    expect(h.store.listPlans).toHaveBeenLastCalledWith('active');
  });

  it('gets a tier, 404ing one that does not exist', async () => {
    const h = buildApiPlanService();
    expect((await h.service.get(PLAN)).id).toBe(PLAN);
    h.store.findPlan.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.get(PLAN))).toBe('not_found');
  });

  it('serves a tier by slug only while it is on sale', async () => {
    const h = buildApiPlanService();
    h.store.findPlanBySlug.mockResolvedValueOnce(planRow());
    expect((await h.service.onSaleBySlug('base')).slug).toBe('base');
    h.store.findPlanBySlug.mockResolvedValueOnce(planRow({ status: 'draft' }));
    expect(await reasonOf(h.service.onSaleBySlug('base'))).toBe('not_found');
    expect(await reasonOf(h.service.onSaleBySlug('missing'))).toBe('not_found');
  });

  it('creates a tier with its audit, refusing a slug already used', async () => {
    const h = buildApiPlanService();
    expect((await h.service.create(INPUT, ACTOR)).id).toBe(PLAN);
    expect(h.audit.record).toHaveBeenCalledOnce();
    h.store.findPlanBySlug.mockResolvedValueOnce(planRow());
    expect(await reasonOf(h.service.create(INPUT, ACTOR))).toBe('slug_taken');
  });

  it('updates a tier keeping its own slug, refusing another tier’s', async () => {
    const h = buildApiPlanService();
    h.store.findPlanBySlug.mockResolvedValueOnce(planRow());
    expect((await h.service.update(PLAN, INPUT, ACTOR)).name).toBe('New');
    h.store.findPlanBySlug.mockResolvedValueOnce(planRow({ id: 'other' }));
    expect(await reasonOf(h.service.update(PLAN, INPUT, ACTOR))).toBe('slug_taken');
    h.store.lockPlan.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.update(PLAN, INPUT, ACTOR))).toBe('not_found');
  });

  it('refuses a status change for a tier that does not exist', async () => {
    const h = buildApiPlanService();
    h.store.lockPlan.mockResolvedValueOnce(null);
    expect(await reasonOf(h.service.setStatus(PLAN, 'retired', ACTOR))).toBe('not_found');
  });
});

/* -------------------------------------------------------------------- access */

const FACTS = {
  businessId: BUSINESS,
  name: 'Acme',
  published: true,
  ownerUserId: ACTOR as string | null,
  categoryIds: ['cat'],
  country: 'GB' as string | null,
};

function buildApiAccessService(facts: Partial<typeof FACTS> | null = {}) {
  const providers = {
    describe: vi.fn(async () =>
      facts === null ? new Map() : new Map([[BUSINESS, { ...FACTS, ...facts }]]),
    ),
  };
  const resolver = {
    can: vi.fn(
      async () =>
        ({ allowed: true }) as { allowed: boolean; reason?: string; upgradePath?: string },
    ),
  };
  const rbac = { rolesOf: vi.fn(async () => ['owner']) };
  const redis = {
    get: vi.fn(async () => null as string | null),
    set: vi.fn(async () => 'OK' as const),
    del: vi.fn(async () => 1),
  };
  const networks = {
    describe: vi.fn(
      async () => new Map<string, { status: string; name: string; ownerUserId: string | null }>(),
    ),
  };
  const service = new ApiAccessService(
    providers as never,
    networks as never,
    resolver as never,
    rbac as never,
    redis as never,
  );
  return { service, providers, networks, resolver, redis };
}

describe('ApiAccessService', () => {
  it('asks can(api.access) of the listing owner with its categories and country', async () => {
    const h = buildApiAccessService();
    expect(await h.service.decide(businessOwner(BUSINESS))).toEqual({
      allowed: true,
      country: 'GB',
    });
    expect(h.resolver.can).toHaveBeenCalledWith(
      {
        userId: ACTOR,
        audience: 'business',
        roles: ['owner'],
        categoryIds: ['cat'],
        country: 'GB',
      },
      'api.access',
      { consume: false },
    );
  });

  it('asks without a country when the listing has none', async () => {
    const h = buildApiAccessService({ country: null });
    expect(await h.service.decide(businessOwner(BUSINESS))).toEqual({
      allowed: true,
      country: null,
    });
    expect(argOf(h.resolver.can, 0)).not.toHaveProperty('country');
  });

  it('is not allowed at plan for a missing, unpublished or ownerless listing', async () => {
    for (const facts of [null, { published: false }, { ownerUserId: null }]) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await buildApiAccessService(facts).service.decide(businessOwner(BUSINESS))).toEqual({
        allowed: false,
        reason: 'plan',
      });
    }
  });

  it('carries the pipeline’s reason and upgrade path when refused', async () => {
    const h = buildApiAccessService();
    h.resolver.can.mockResolvedValueOnce({ allowed: false, reason: 'geo', upgradePath: 'pro' });
    expect(await h.service.decide(businessOwner(BUSINESS))).toEqual({
      allowed: false,
      reason: 'geo',
      upgradePath: 'pro',
    });
    h.resolver.can.mockResolvedValueOnce({ allowed: false, reason: 'flag' });
    expect(await h.service.decide(businessOwner(BUSINESS))).toEqual({
      allowed: false,
      reason: 'flag',
    });
  });

  it('treats a failure to ask as not allowed', async () => {
    const h = buildApiAccessService();
    h.providers.describe.mockRejectedValueOnce(new Error('down'));
    expect(await h.service.decide(businessOwner(BUSINESS))).toEqual({
      allowed: false,
      reason: 'plan',
    });
    h.providers.describe.mockRejectedValueOnce('down');
    expect(await h.service.decide(businessOwner(BUSINESS))).toEqual({
      allowed: false,
      reason: 'plan',
    });
  });

  it('answers a cached decision without asking again', async () => {
    const h = buildApiAccessService();
    h.redis.get.mockResolvedValueOnce(JSON.stringify({ allowed: false, reason: 'flag' }));
    expect(await h.service.cached(businessOwner(BUSINESS))).toEqual({
      allowed: false,
      reason: 'flag',
    });
    expect(h.resolver.can).not.toHaveBeenCalled();
  });

  it('decides and caches on a miss, and survives a cache that cannot be read or written', async () => {
    const h = buildApiAccessService();
    expect(await h.service.cached(businessOwner(BUSINESS))).toMatchObject({ allowed: true });
    expect(h.redis.set).toHaveBeenCalledWith(
      expect.any(String),
      JSON.stringify({ allowed: true, country: 'GB' }),
      'EX',
      expect.any(Number),
    );
    h.redis.get.mockRejectedValueOnce(new Error('down'));
    h.redis.set.mockRejectedValueOnce(new Error('down'));
    expect(await h.service.cached(businessOwner(BUSINESS))).toMatchObject({ allowed: true });
  });

  it('forgets a decision, and a failed forget is harmless', async () => {
    const h = buildApiAccessService();
    await h.service.forget(businessOwner(BUSINESS));
    expect(h.redis.del).toHaveBeenCalledOnce();
    h.redis.del.mockRejectedValueOnce(new Error('down'));
    await expect(h.service.forget(businessOwner(BUSINESS))).resolves.toBeUndefined();
  });
});

/* ------------------------------------------------------------ announcements */

function buildApiBillingAnnouncer() {
  const notifications = { trigger: vi.fn(async () => undefined) };
  const providers = {
    describe: vi.fn(async () => new Map([[BUSINESS, { name: 'Acme' }]])),
  };
  return {
    announcer: new ApiBillingAnnouncer(notifications as never, providers as never, {
      describe: async () => new Map(),
    }),
    notifications,
    providers,
  };
}

describe('ApiBillingAnnouncer', () => {
  const INVOICE: ApiInvoiceRow = {
    id: 'inv-1',
    applicationId: APPLICATION,
    month: '2026-08',
    businessId: BUSINESS,
    networkId: null,
    apiPlanId: PLAN,
    planPriceMinor: 1250,
    overageCalls: 0,
    overageAmountMinor: 0,
    amountMinor: 1250,
    currency: 'EUR',
    billingUserId: ACTOR,
    status: 'failed',
    attempts: 2,
    transactionId: null,
    lastError: 'card_declined',
    paidAt: null,
    createdAt: AT,
    updatedAt: AT,
  };

  it('tells the billing member a payment failed, keyed per attempt', async () => {
    const h = buildApiBillingAnnouncer();
    await h.announcer.paymentFailed(INVOICE, 'CRM sync');
    expect(h.notifications.trigger).toHaveBeenCalledWith({
      templateKey: 'business.api_payment_failed',
      recipients: [{ userId: ACTOR }],
      variables: {
        businessName: 'Acme',
        applicationName: 'CRM sync',
        month: '2026-08',
        amount: '€12.50',
      },
      idempotencyKey: 'api-payment-failed:inv-1:2',
    });
  });

  it('tells nobody when there is no billing member', async () => {
    const h = buildApiBillingAnnouncer();
    await h.announcer.paymentFailed({ ...INVOICE, billingUserId: null }, 'x');
    await h.announcer.usageAlert({
      recipientUserId: null,
      owner: businessOwner(BUSINESS),
      applicationId: APPLICATION,
      applicationName: 'x',
      month: '2026-09',
      percent: 80,
      calls: 800,
      includedCalls: 1000,
    });
    expect(h.notifications.trigger).not.toHaveBeenCalled();
  });

  it('sends a usage alert with grouped figures, naming the business generically when it cannot', async () => {
    const h = buildApiBillingAnnouncer();
    h.providers.describe.mockRejectedValueOnce(new Error('down'));
    await h.announcer.usageAlert({
      recipientUserId: ACTOR,
      owner: businessOwner(BUSINESS),
      applicationId: APPLICATION,
      applicationName: 'Sync',
      month: '2026-09',
      percent: 100,
      calls: 12_345,
      includedCalls: 10_000,
    });
    expect(h.notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'business.api_usage_alert',
        variables: expect.objectContaining({
          businessName: 'Your business',
          calls: '12,345',
          includedCalls: '10,000',
          percent: '100',
        }),
        idempotencyKey: `api-usage-alert:${APPLICATION}:2026-09:100`,
      }),
    );
  });

  it('never fails the caller when a notification cannot be sent', async () => {
    const h = buildApiBillingAnnouncer();
    h.notifications.trigger.mockRejectedValueOnce(new Error('down'));
    await expect(h.announcer.paymentFailed(INVOICE, 'x')).resolves.toBeUndefined();
    h.notifications.trigger.mockRejectedValueOnce('down');
    await expect(h.announcer.paymentFailed(INVOICE, 'x')).resolves.toBeUndefined();
  });

  it('formats minor units without a float, zero-decimal and negative amounts included', () => {
    expect(formatMinor(1250, 'EUR')).toBe('€12.50');
    expect(formatMinor(500, 'JPY')).toBe('¥500');
    expect(formatMinor(-5, 'USD')).toBe('-$0.05');
  });
});

/* --------------------------------------------------------------------- usage */

function buildUsageReadService(months = [monthRow({ month: '2026-09', status: 'open' })]) {
  const store = {
    dailyBetween: vi.fn(async () => [
      { applicationId: APPLICATION, day: '2026-09-02', resource: 'places' as const, calls: 4 },
    ]),
    monthsOf: vi.fn(async () => months),
  };
  return { service: new UsageReadService(store as never), store };
}

describe('UsageReadService', () => {
  it('reports this month by default, with its totals', async () => {
    const h = buildUsageReadService();
    const report = await h.service.report(APPLICATION, undefined, new Date('2026-09-15T00:00:00Z'));
    expect(report).toMatchObject({
      month: '2026-09',
      days: [{ day: '2026-09-02', resource: 'places', calls: 4 }],
      totals: { month: '2026-09' },
    });
    expect(h.store.dailyBetween).toHaveBeenCalledWith(APPLICATION, '2026-09-01', '2026-10-01');
  });

  it('reports no totals for a month that has none', async () => {
    const h = buildUsageReadService([]);
    expect((await h.service.report(APPLICATION, '2026-07')).totals).toBeNull();
  });

  it('lists months on the wire', async () => {
    const h = buildUsageReadService();
    expect((await h.service.months(APPLICATION))[0]?.month).toBe('2026-09');
  });
});

/* ------------------------------------------------------------- data rights */

function buildPublicApiDataRightsContributor() {
  let contributor:
    | {
        erase: (userId: string) => Promise<unknown>;
        exportFor: (userId: string) => Promise<Record<string, unknown>>;
      }
    | undefined;
  const registry = {
    register: vi.fn((entry: typeof contributor) => {
      contributor = entry;
    }),
  };
  const store = {
    detachActor: vi.fn(async () => 3),
    actorRowsOf: vi.fn(async () => ({
      applications: [applicationRow()],
      keys: [
        {
          id: 'k1',
          applicationId: APPLICATION,
          name: 'k',
          prefix: 'p',
          scopes: [],
          allowedCidrs: [],
          status: 'revoked' as const,
          lastUsedAt: null,
          createdBy: 'someone-else',
          createdAt: AT,
          revokedAt: AT,
        },
      ],
      clients: [
        {
          id: 'c1',
          applicationId: APPLICATION,
          name: 'c',
          clientId: 'cid',
          secretHash: 'h',
          scopes: [],
          status: 'active' as const,
          createdBy: ACTOR,
          createdAt: AT,
          revokedAt: null,
        },
      ],
    })),
  };
  const billing = {
    detachPayer: vi.fn(async () => 2),
    billingRowsOf: vi.fn(async () => ({
      accounts: [{ businessId: BUSINESS, billingUserId: ACTOR, createdAt: AT, updatedAt: AT }],
      invoices: [
        {
          id: 'inv-1',
          businessId: BUSINESS,
          month: '2026-08',
          amountMinor: 100,
          currency: 'USD',
          status: 'paid',
        },
      ],
    })),
  };
  const unit = new PublicApiDataRightsContributor(
    registry as never,
    store as never,
    billing as never,
  );
  unit.onModuleInit();
  if (contributor === undefined) throw new Error('nothing registered');
  return { contributor, registry };
}

describe('PublicApiDataRightsContributor', () => {
  it('registers as public_api and erases by detaching, never deleting', async () => {
    const h = buildPublicApiDataRightsContributor();
    expect(h.registry.register).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'public_api' }),
    );
    expect(await h.contributor.erase(ACTOR)).toEqual({
      removed: {},
      retained: { public_api_actor_references: 3, public_api_payer_references: 2 },
    });
  });

  it('exports what names the person, saying which credentials they created', async () => {
    const h = buildPublicApiDataRightsContributor();
    const exported = await h.contributor.exportFor(ACTOR);
    expect(exported['billingMemberOf']).toEqual([
      { businessId: BUSINESS, since: AT.toISOString() },
    ]);
    expect(exported['keys']).toEqual([
      expect.objectContaining({ createdByYou: false, revokedAt: AT.toISOString() }),
    ]);
    expect(exported['oauthClients']).toEqual([
      expect.objectContaining({ createdByYou: true, revokedAt: null }),
    ]);
    expect(exported['applicationsCreated']).toHaveLength(1);
    expect(exported['invoicesChargedToYou']).toHaveLength(1);
  });
});
