/**
 * The developer portal's writes (P91 · ADR-118 §3–§5): `api.access` asked of the
 * business, a tier on sale, a served version, the caps, scopes bounded by the
 * tier, secrets shown once and stored as hashes — and the plan builder's
 * transitions.
 */

import { describe, expect, it } from 'vitest';
import { DeveloperRulesSchema } from '@jeiger/contracts';

import { hashBearerToken } from '../../../../src/common/bearer-token.js';
import type { AuditService } from '../../../../src/modules/config/audit.service.js';
import type { ApiAccessService } from '../../../../src/modules/monetization/public-api/access/api-access.service.js';
import { ApplicationService } from '../../../../src/modules/monetization/public-api/applications/application.service.js';
import { DeveloperController } from '../../../../src/modules/monetization/public-api/controllers/developer.controller.js';
import { CredentialService } from '../../../../src/modules/monetization/public-api/credentials/credential.service.js';
import { ApiPlanService } from '../../../../src/modules/monetization/public-api/plans/api-plan.service.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import type { PublicApiStore } from '../../../../src/modules/monetization/public-api/public-api.store.js';
import type {
  ApiApplicationRow,
  ApiKeyRow,
  ApiOwner,
  ApiPlanRow,
} from '../../../../src/modules/monetization/public-api/public-api.types.js';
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
import {
  businessOwner,
  ownerIds,
  ownsRow,
} from '../../../../src/modules/monetization/public-api/public-api.owner.js';

class PortalFakeStore {
  plans = new Map<string, ApiPlanRow>([[PLAN, planRow()]]);
  applications = new Map<string, ApiApplicationRow>([[APPLICATION, applicationRow()]]);
  keys: (ApiKeyRow & { keyHash: string })[] = [];
  locks: string[] = [];

  transaction = async <T>(work: (manager: unknown) => Promise<T>): Promise<T> => work({});
  lockScope = async (scope: string) => {
    this.locks.push(scope);
  };
  findPlan = async (id: string) => this.plans.get(id) ?? null;
  findPlanBySlug = async (slug: string) =>
    [...this.plans.values()].find((plan) => plan.slug === slug) ?? null;
  lockPlan = async (id: string) => this.plans.get(id) ?? null;
  setPlanStatus = async (id: string, status: ApiPlanRow['status']) => {
    const plan = { ...(this.plans.get(id) as ApiPlanRow), status };
    this.plans.set(id, plan);
    return plan;
  };
  findApplication = async (id: string) => this.applications.get(id) ?? null;
  lockApplication = async (id: string) => this.applications.get(id) ?? null;
  countApplications = async (owner: ApiOwner) =>
    [...this.applications.values()].filter((row) => ownsRow(owner, row)).length;
  insertApplication = async ({
    owner,
    ...values
  }: {
    owner: ApiOwner;
    apiPlanId: string;
    name: string;
  }) => {
    const row = applicationRow({
      ...values,
      ...ownerIds(owner),
      id: `app-${String(this.applications.size)}`,
    });
    this.applications.set(row.id, row);
    return row;
  };
  countLiveCredentials = async (applicationId: string) =>
    this.keys.filter((key) => key.applicationId === applicationId && key.status === 'active')
      .length;
  insertKey = async (values: {
    applicationId: string;
    name: string;
    keyHash: string;
    prefix: string;
    scopes: ApiKeyRow['scopes'];
    allowedCidrs: string[];
  }) => {
    const row = {
      id: `key-${String(this.keys.length)}`,
      status: 'active' as const,
      lastUsedAt: null,
      createdBy: ACTOR,
      createdAt: new Date(),
      revokedAt: null,
      ...values,
    };
    this.keys.push(row);
    return row;
  };
  findKey = async (id: string) => this.keys.find((key) => key.id === id) ?? null;
  revoke = async (_table: string, id: string) => {
    const key = this.keys.find((entry) => entry.id === id);
    if (key?.status !== 'active') return false;
    Object.assign(key, { status: 'revoked', revokedAt: new Date() });
    return true;
  };
}

function servicesWith(store: PortalFakeStore, allowed = true) {
  const audits: unknown[] = [];
  const audit = {
    record: async (entry: unknown) => {
      audits.push(entry);
    },
  } as unknown as AuditService;
  const access = {
    decide: async () =>
      allowed
        ? { allowed: true, country: 'GB' }
        : { allowed: false, reason: 'plan', upgradePath: 'pro' },
  } as unknown as ApiAccessService;
  const config = fakeConfig(DEFAULT_CONFIG);
  const applications = new ApplicationService(
    store as unknown as PublicApiStore,
    access,
    config,
    audit,
  );
  return {
    applications,
    credentials: new CredentialService(
      store as unknown as PublicApiStore,
      applications,
      config,
      audit,
    ),
    plans: new ApiPlanService(store as unknown as PublicApiStore, audit),
    audits,
  };
}

async function reasonOf(promise: Promise<unknown>): Promise<string> {
  const error = await promise.catch((caught: unknown) => caught);
  if (error instanceof PublicApiRejectedError) return error.reason;
  throw new Error(`expected a refusal, got ${JSON.stringify(error)}`);
}

const INPUT = { name: 'Sync', description: null, apiPlanId: PLAN, apiVersion: '1' };

describe('ApplicationService', () => {
  it('refuses a business whose plan does not include api.access, with can()’s step', async () => {
    const { applications } = servicesWith(new PortalFakeStore(), false);
    const error = await applications
      .create(businessOwner(BUSINESS), INPUT, ACTOR)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicApiRejectedError);
    expect((error as PublicApiRejectedError).reason).toBe('access_denied');
    expect((error as PublicApiRejectedError).details).toEqual({
      denied: 'plan',
      upgradePath: 'pro',
    });
  });

  it('refuses a tier not on sale and a version not served', async () => {
    const store = new PortalFakeStore();
    store.plans.set(PLAN, planRow({ status: 'draft' }));
    const { applications } = servicesWith(store);
    expect(await reasonOf(applications.create(businessOwner(BUSINESS), INPUT, ACTOR))).toBe(
      'plan_unavailable',
    );
    store.plans.set(PLAN, planRow());
    expect(
      await reasonOf(
        applications.create(businessOwner(BUSINESS), { ...INPUT, apiVersion: '9' }, ACTOR),
      ),
    ).toBe('version_unsupported');
  });

  it('counts a business’s applications under its own lock against the cap', async () => {
    const store = new PortalFakeStore();
    const { applications } = servicesWith(store);
    await applications.create(businessOwner(BUSINESS), INPUT, ACTOR); // 2 of 2
    expect(await reasonOf(applications.create(businessOwner(BUSINESS), INPUT, ACTOR))).toBe(
      'limit_reached',
    );
    expect(store.locks).toContain(`api-applications:business:${BUSINESS}`);
  });

  it('answers another business’s application as not found', async () => {
    const { applications } = servicesWith(new PortalFakeStore());
    expect(await reasonOf(applications.owned(businessOwner(OTHER_BUSINESS), APPLICATION))).toBe(
      'not_found',
    );
  });
});

function controllerWith(
  decision: unknown,
  config: Record<string, unknown> = DEFAULT_CONFIG,
): DeveloperController {
  const access = { decide: async () => decision } as unknown as ApiAccessService;
  const none = {} as never;
  return new DeveloperController(none, none, none, none, access, fakeConfig(config));
}

describe('GET …/developer/rules (P93c)', () => {
  it('answers the owner’s access, the served versions and the caps, in the wire shape', async () => {
    const rules = await controllerWith(
      { allowed: false, reason: 'plan', upgradePath: 'pro' },
      { ...DEFAULT_CONFIG, 'api.supported_versions': ['1', '2'], 'api.deprecated_versions': ['1'] },
    ).rules(BUSINESS);
    expect(DeveloperRulesSchema.parse(rules)).toEqual({
      access: { allowed: false, reason: 'plan', upgradePath: 'pro' },
      supportedVersions: ['1', '2'],
      deprecatedVersions: ['1'],
      applicationsMax: 2,
      credentialsMaxPerApplication: 2,
    });
  });

  it('carries no reason when access is allowed, and a null upgrade path when none was given', async () => {
    expect((await controllerWith({ allowed: true, country: 'GB' }).rules(BUSINESS)).access).toEqual(
      { allowed: true, reason: null, upgradePath: null },
    );
    expect(
      (await controllerWith({ allowed: false, reason: 'flag' }).rules(BUSINESS)).access,
    ).toEqual({ allowed: false, reason: 'flag', upgradePath: null });
  });
});

describe('CredentialService', () => {
  it('shows the secret once and stores only its hash and a short prefix', async () => {
    const store = new PortalFakeStore();
    const { credentials } = servicesWith(store);
    const created = await credentials.createKey(
      businessOwner(BUSINESS),
      APPLICATION,
      { name: 'server', scopes: ['places:read'], allowedCidrs: ['203.0.113.0/24'] },
      ACTOR,
    );
    expect(created.secret).toMatch(/^jk_[A-Za-z0-9_-]{43}$/u);
    expect(store.keys[0]?.keyHash).toBe(hashBearerToken(created.secret));
    expect(created.key.prefix).toBe(created.secret.slice(0, 11));
    expect(JSON.stringify(created.key)).not.toContain(created.secret);
  });

  it('refuses a scope the application’s tier does not sell, at its index', async () => {
    const { credentials } = servicesWith(new PortalFakeStore());
    const error = await credentials
      .createKey(
        businessOwner(BUSINESS),
        APPLICATION,
        { name: 's', scopes: ['places:read', 'leads:read'], allowedCidrs: [] },
        ACTOR,
      )
      .catch((caught: unknown) => caught);
    expect((error as PublicApiRejectedError).reason).toBe('invalid');
    expect((error as PublicApiRejectedError).details).toMatchObject({
      fieldErrors: [{ field: 'scopes.1', code: 'not_in_plan' }],
    });
  });

  it('refuses a malformed address range through the contracts schema', async () => {
    const { credentials } = servicesWith(new PortalFakeStore());
    expect(
      await reasonOf(
        credentials.createKey(
          businessOwner(BUSINESS),
          APPLICATION,
          { name: 's', scopes: ['places:read'], allowedCidrs: ['999.1.1.1/40'] },
          ACTOR,
        ),
      ),
    ).toBe('invalid');
  });

  it('caps live credentials, and revoking one frees a place — revoking twice is a conflict', async () => {
    const store = new PortalFakeStore();
    const { credentials } = servicesWith(store);
    const input = { name: 's', scopes: ['places:read' as const], allowedCidrs: [] };
    await credentials.createKey(businessOwner(BUSINESS), APPLICATION, input, ACTOR);
    await credentials.createKey(businessOwner(BUSINESS), APPLICATION, input, ACTOR);
    expect(
      await reasonOf(credentials.createKey(businessOwner(BUSINESS), APPLICATION, input, ACTOR)),
    ).toBe('limit_reached');
    await credentials.revoke('key', businessOwner(BUSINESS), APPLICATION, 'key-0', ACTOR);
    await expect(
      credentials.createKey(businessOwner(BUSINESS), APPLICATION, input, ACTOR),
    ).resolves.toBeDefined();
    expect(
      await reasonOf(
        credentials.revoke('key', businessOwner(BUSINESS), APPLICATION, 'key-0', ACTOR),
      ),
    ).toBe('wrong_state');
  });

  it('lets a lapsed plan revoke but not create', async () => {
    const store = new PortalFakeStore();
    const { credentials } = servicesWith(store);
    await credentials.createKey(
      businessOwner(BUSINESS),
      APPLICATION,
      { name: 's', scopes: ['places:read'], allowedCidrs: [] },
      ACTOR,
    );
    const lapsed = servicesWith(store, false).credentials;
    expect(
      await reasonOf(
        lapsed.createKey(
          businessOwner(BUSINESS),
          APPLICATION,
          { name: 's', scopes: ['places:read'], allowedCidrs: [] },
          ACTOR,
        ),
      ),
    ).toBe('access_denied');
    await expect(
      lapsed.revoke('key', businessOwner(BUSINESS), APPLICATION, 'key-0', ACTOR),
    ).resolves.toBeUndefined();
  });

  it('audits an administrator’s revoke and not the owner’s', async () => {
    const store = new PortalFakeStore();
    const { credentials, audits } = servicesWith(store);
    const input = { name: 's', scopes: ['places:read' as const], allowedCidrs: [] };
    await credentials.createKey(businessOwner(BUSINESS), APPLICATION, input, ACTOR);
    await credentials.createKey(businessOwner(BUSINESS), APPLICATION, input, ACTOR);
    await credentials.revoke('key', businessOwner(BUSINESS), APPLICATION, 'key-0', ACTOR);
    expect(audits).toHaveLength(0);
    await credentials.adminRevoke('key', 'key-1', ACTOR);
    expect(audits).toEqual([
      expect.objectContaining({ action: 'api.key.revoke', entityId: 'key-1' }),
    ]);
  });
});

describe('ApiPlanService transitions', () => {
  it('puts a draft on sale, retires it, and brings it back — never back to draft', async () => {
    const store = new PortalFakeStore();
    store.plans.set(PLAN, planRow({ status: 'draft' }));
    const { plans, audits } = servicesWith(store);
    expect((await plans.setStatus(PLAN, 'active', ACTOR)).status).toBe('active');
    expect((await plans.setStatus(PLAN, 'retired', ACTOR)).status).toBe('retired');
    expect((await plans.setStatus(PLAN, 'active', ACTOR)).status).toBe('active');
    expect(await reasonOf(plans.setStatus(PLAN, 'draft', ACTOR))).toBe('wrong_state');
    expect(audits).toHaveLength(3);
  });

  it('refuses a tier field the catalogue does not have before writing anything', async () => {
    const { plans } = servicesWith(new PortalFakeStore());
    const error = await plans
      .create(
        {
          slug: 'odd',
          name: 'Odd',
          description: null,
          includedCallsPerMonth: 1,
          rateLimitPerMinute: 1,
          scopes: ['places:read'],
          fields: { places: ['ownerUserId'] },
          priceMinor: 0,
          currency: 'USD',
        },
        ACTOR,
      )
      .catch((caught: unknown) => caught);
    expect((error as PublicApiRejectedError).reason).toBe('invalid');
    expect((error as PublicApiRejectedError).details).toMatchObject({
      fieldErrors: [{ field: 'fields.places.0' }],
    });
  });
});
