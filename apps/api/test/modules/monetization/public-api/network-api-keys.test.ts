/* oxlint-disable no-await-in-loop -- each owner and stranger is asked in turn, so a failure names which. */
/**
 * A Pro Network's API applications and keys (P100h · `NET-1`, `MON-3`; PRD §12
 * q922; ADR-138).
 *
 * The acceptance: **a network key cannot read another owner's data** — not a
 * business's leads, not another network's applications, credentials, usage or
 * invoices — and the gateway, metering and abuse scan are unchanged for
 * business keys (the eleven sibling suites, unedited in what they assert about
 * a business, say the second half).
 *
 * Real services throughout — `ApiAccessService`, `ApplicationService`,
 * `CredentialService`, `ApiCallerResolver`, `PublicResourcesService`,
 * `ApiBillingAccountService`, `ApiInvoiceService`, `ApiAbuseScanService` —
 * over in-memory stores, with the **real** `RbacService` (the RBAC suite's fake
 * repository, P100a's parent hook and `NetworkScopeParents`) and the real
 * `NetworkApiOwnersProvider` over `FakeNetworkStore`. The schema's half (the
 * owner CHECKs, the per-owner reads) is `public-api.integration.test.ts`.
 */

import { PATH_METADATA } from '@nestjs/common/constants.js';
import type { ApiApplication, PublicApiScope } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { mintPrefixedSecret } from '../../../../src/common/bearer-token.js';
import { RbacScopeParentRegistry } from '../../../../src/modules/config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../../../src/modules/config/rbac/rbac.service.js';
import {
  PERMISSION_SCOPE_KEY,
  PERMISSIONS_KEY,
} from '../../../../src/modules/config/rbac/roles.guard.js';
import { REQUIRES_KEY } from '../../../../src/modules/entitlement/can/requires.guard.js';
import type { ApiChargeRequest } from '../../../../src/modules/commerce/api-billing/api-billing.port.js';
import { NetworkApiOwnersProvider } from '../../../../src/modules/group/networks/network-api-owners.provider.js';
import { NetworkScopeParents } from '../../../../src/modules/group/networks/network-contributors.js';
import { ApiAbuseScanService } from '../../../../src/modules/monetization/public-api/abuse/api-abuse-scan.service.js';
import { ApiAccessService } from '../../../../src/modules/monetization/public-api/access/api-access.service.js';
import { ApplicationService } from '../../../../src/modules/monetization/public-api/applications/application.service.js';
import { ApiBillingAccountService } from '../../../../src/modules/monetization/public-api/billing/api-billing-account.service.js';
import { ApiBillingAnnouncer } from '../../../../src/modules/monetization/public-api/billing/api-billing.announcer.js';
import type { ApiBillingStore } from '../../../../src/modules/monetization/public-api/billing/api-billing.store.js';
import { ApiInvoiceService } from '../../../../src/modules/monetization/public-api/billing/api-invoice.service.js';
import { NetworkDeveloperBillingController } from '../../../../src/modules/monetization/public-api/controllers/network-developer-billing.controller.js';
import { NetworkDeveloperController } from '../../../../src/modules/monetization/public-api/controllers/network-developer.controller.js';
import { CredentialService } from '../../../../src/modules/monetization/public-api/credentials/credential.service.js';
import { ApiCallerResolver } from '../../../../src/modules/monetization/public-api/gateway/api-caller.resolver.js';
import { OauthTokenService } from '../../../../src/modules/monetization/public-api/gateway/oauth-token.service.js';
import { redisKeys } from '../../../../src/modules/monetization/public-api/public-api.constants.js';
import { PublicApiRejectedError } from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import {
  businessOwner,
  networkOwner,
  ownerIds,
  ownsRow,
} from '../../../../src/modules/monetization/public-api/public-api.owner.js';
import type { PublicApiStore } from '../../../../src/modules/monetization/public-api/public-api.store.js';
import type {
  ApiApplicationRow,
  ApiCaller,
  ApiKeyRow,
  ApiOwner,
} from '../../../../src/modules/monetization/public-api/public-api.types.js';
import { PublicResourcesService } from '../../../../src/modules/monetization/public-api/resources/public-resources.service.js';
import type { TrustDetectionInput } from '../../../../src/modules/trust/detections/trust-detections.port.js';
import { FakeKeyValue, fakeUserRoleRepository, grantRow } from '../../config/rbac/support/fakes.js';
import {
  FakeNetworkStore,
  NETWORK,
  OTHER_NETWORK,
  networkRow,
} from '../../group/support/network-fakes.js';
import { FakeBillingStore, monthRow } from './support/billing-fakes.js';
import {
  ACTOR,
  BUSINESS,
  DEFAULT_CONFIG,
  FakeRedis,
  PLAN,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';

const FOUNDER = 'aaaaaaaa-3333-4000-8000-000000000001';
const NETWORK_ADMIN = 'aaaaaaaa-3333-4000-8000-000000000002';
const OTHER_NETWORK_ADMIN = 'aaaaaaaa-3333-4000-8000-000000000003';
const GROUP_ORGANIZER = 'aaaaaaaa-3333-4000-8000-000000000004';
const BUSINESS_OWNER = 'aaaaaaaa-3333-4000-8000-000000000005';
const GROUP_A = 'bbbbbbbb-3333-4000-8000-00000000000a';

const NETWORK_APP = '0a0a0a0a-3333-4000-8000-000000000001';
const OTHER_NETWORK_APP = '0a0a0a0a-3333-4000-8000-000000000002';
const BUSINESS_APP = '0a0a0a0a-3333-4000-8000-000000000003';

/** A tier that sells all four resources — so only the owner rule can keep a network from leads. */
const ALL_FOUR = planRow({
  scopes: ['places:read', 'events:read', 'products:read', 'leads:read'],
  fields: { places: ['name'], events: ['title'], products: ['name'], leads: ['status'] },
});

async function reasonOf(work: Promise<unknown>): Promise<string> {
  const error = await work.catch((caught: unknown) => caught);
  if (error instanceof PublicApiRejectedError) return error.reason;
  throw new Error(`expected a refusal, got ${JSON.stringify(error)}`);
}

/* ------------------------------------------------------------------ the world */

/** RBAC as it is: a Network Admin of N and of M, a member group's organizer, a business's owner. */
function rbacWorld() {
  const { repository } = fakeUserRoleRepository([
    grantRow({
      id: 'g-1',
      user_id: NETWORK_ADMIN,
      role: 'network.admin',
      scope: 'network',
      scope_id: NETWORK,
    }),
    grantRow({
      id: 'g-2',
      user_id: OTHER_NETWORK_ADMIN,
      role: 'network.admin',
      scope: 'network',
      scope_id: OTHER_NETWORK,
    }),
    grantRow({
      id: 'g-3',
      user_id: GROUP_ORGANIZER,
      role: 'group.primary_organizer',
      scope: 'group',
      scope_id: GROUP_A,
    }),
    grantRow({
      id: 'g-4',
      user_id: BUSINESS_OWNER,
      role: 'business.owner',
      scope: 'business',
      scope_id: BUSINESS,
    }),
  ]);
  const parents = new RbacScopeParentRegistry();
  const rbac = new RbacService(
    repository as never,
    {} as never,
    {} as never,
    new FakeKeyValue(),
    {} as never,
    parents,
  );
  const networks = new FakeNetworkStore();
  networks.seedNetwork(networkRow({ id: NETWORK, status: 'approved', ownerUserId: FOUNDER }));
  networks.seedNetwork(
    networkRow({ id: OTHER_NETWORK, slug: 'other', status: 'approved', ownerUserId: FOUNDER }),
  );
  networks.seedMembership(NETWORK, GROUP_A);
  new NetworkScopeParents(parents, networks as never).onModuleInit();
  return { rbac, networks, owners: new NetworkApiOwnersProvider(networks as never) };
}

/** `api.access` as the resolver answers it: allowed, or the step that refused. */
function resolverAnswering(allowed: boolean) {
  return {
    can: vi.fn(async () =>
      allowed ? { allowed: true } : { allowed: false, reason: 'plan', upgradePath: 'plan-pro' },
    ),
  };
}

function accessService(allowed = true) {
  const world = rbacWorld();
  // The business's listing, published and claimed — a network is never looked up here.
  const providers = {
    describe: vi.fn(
      async () =>
        new Map([
          [
            BUSINESS,
            { published: true, ownerUserId: BUSINESS_OWNER, categoryIds: [], country: 'GB' },
          ],
        ]),
    ),
  };
  const resolver = resolverAnswering(allowed);
  const redis = new FakeRedis();
  const access = new ApiAccessService(
    providers as never,
    world.owners,
    resolver as never,
    world.rbac,
    redis,
  );
  return { access, world, providers, resolver, redis };
}

/** The applications table, in memory: three owners, one application each. */
class ApplicationsStore {
  readonly rows = new Map<string, ApiApplicationRow>([
    [NETWORK_APP, applicationRow({ id: NETWORK_APP, businessId: null, networkId: NETWORK })],
    [
      OTHER_NETWORK_APP,
      applicationRow({ id: OTHER_NETWORK_APP, businessId: null, networkId: OTHER_NETWORK }),
    ],
    [BUSINESS_APP, applicationRow({ id: BUSINESS_APP })],
  ]);
  readonly locks: string[] = [];
  readonly keys: (ApiKeyRow & { keyHash: string })[] = [];

  transaction = async <T>(work: (manager: unknown) => Promise<T>): Promise<T> => work({});
  lockScope = async (scope: string) => {
    this.locks.push(scope);
  };
  findPlan = async () => ALL_FOUR;
  applicationsOf = async (owner: ApiOwner) =>
    [...this.rows.values()].filter((row) => ownsRow(owner, row));
  findApplication = async (id: string) => this.rows.get(id) ?? null;
  lockApplication = async (id: string) => this.rows.get(id) ?? null;
  countApplications = async (owner: ApiOwner) => (await this.applicationsOf(owner)).length;
  insertApplication = async ({ owner, ...values }: { owner: ApiOwner; name: string }) => {
    const row = applicationRow({ ...values, ...ownerIds(owner), id: `app-${this.rows.size}` });
    this.rows.set(row.id, row);
    return row;
  };
  keysOf = async (applicationId: string) =>
    this.keys.filter((key) => key.applicationId === applicationId);
  countLiveCredentials = async () => 0;
  insertKey = async (values: {
    applicationId: string;
    name: string;
    keyHash: string;
    prefix: string;
    scopes: PublicApiScope[];
    allowedCidrs: string[];
  }) => {
    const row = {
      ...values,
      id: `key-${String(this.keys.length + 1)}`,
      status: 'active' as const,
      lastUsedAt: null,
      createdBy: ACTOR,
      createdAt: new Date(),
      revokedAt: null,
    };
    this.keys.push(row);
    return row;
  };
}

function portal(allowed = true) {
  const store = new ApplicationsStore();
  const { access, resolver } = accessService(allowed);
  const config = fakeConfig({ ...DEFAULT_CONFIG });
  const audit = { record: vi.fn(async () => undefined) };
  const applications = new ApplicationService(store as never, access, config, audit as never);
  const credentials = new CredentialService(store as never, applications, config, audit as never);
  return { store, applications, credentials, resolver };
}

/* ------------------------------------------------------------------- access */

describe('api.access for a network (q922)', () => {
  it('is asked of the founder’s organizer plan, consuming nothing, and never of a listing', async () => {
    const h = accessService();
    expect(await h.access.decide(networkOwner(NETWORK))).toEqual({ allowed: true, country: null });
    expect(h.resolver.can).toHaveBeenCalledWith(
      { userId: FOUNDER, audience: 'organizer', roles: expect.any(Array) },
      'api.access',
      { consume: false },
    );
    expect(h.providers.describe).not.toHaveBeenCalled();
  });

  it('words a network’s refusal for a network', async () => {
    const h = portal(false);
    const error = await h.applications
      .assertAccess(networkOwner(NETWORK))
      .catch((caught: unknown) => caught);
    expect((error as PublicApiRejectedError).message).toBe(
      'This network is not approved, or its founder’s plan does not include API access.',
    );
  });

  it('passes the founder’s refusal through with its step and upgrade path', async () => {
    const h = accessService(false);
    expect(await h.access.decide(networkOwner(NETWORK))).toEqual({
      allowed: false,
      reason: 'plan',
      upgradePath: 'plan-pro',
    });
  });

  it('sells nothing to a network that is pending, suspended, unknown or founderless', async () => {
    for (const change of [
      { status: 'pending' as const },
      { status: 'suspended' as const },
      { ownerUserId: null },
    ]) {
      const h = accessService();
      h.world.networks.seedNetwork(
        networkRow({ id: NETWORK, ownerUserId: FOUNDER, status: 'approved', ...change }),
      );
      expect(await h.access.decide(networkOwner(NETWORK)), JSON.stringify(change)).toEqual({
        allowed: false,
        reason: 'plan',
      });
      expect(h.resolver.can).not.toHaveBeenCalled();
    }
    const unknown = accessService();
    expect(await unknown.access.decide(networkOwner(BUSINESS))).toEqual({
      allowed: false,
      reason: 'plan',
    });
  });

  it('caches a network’s answer apart from a business’s of the same id', async () => {
    const h = accessService();
    await h.access.cached(networkOwner(NETWORK));
    expect(h.redis.strings.has(redisKeys.access(networkOwner(NETWORK)))).toBe(true);
    expect(h.redis.strings.has(redisKeys.access(businessOwner(NETWORK)))).toBe(false);
  });
});

/* ------------------------------------------------------------- applications */

describe('a network’s applications', () => {
  it('are created under the network’s own lock and cap, owned by the network alone', async () => {
    const h = portal();
    const created = await h.applications.create(
      networkOwner(NETWORK),
      { name: 'Directory sync', description: null, apiPlanId: PLAN, apiVersion: '1' },
      ACTOR,
    );
    expect(created).toMatchObject({ ownerType: 'network', networkId: NETWORK, businessId: null });
    expect(h.store.locks).toEqual([`api-applications:network:${NETWORK}`]);
    // The cap is two; N had one and now has two, and a business's or another network's do not count.
    expect(
      await reasonOf(
        h.applications.create(
          networkOwner(NETWORK),
          { name: 'x', description: null, apiPlanId: PLAN, apiVersion: '1' },
          ACTOR,
        ),
      ),
    ).toBe('limit_reached');
    expect((await h.applications.list(networkOwner(NETWORK))).map((app) => app.id)).toEqual([
      NETWORK_APP,
      created.id,
    ]);
  });

  it('refuses a network whose founder’s plan does not sell api.access', async () => {
    const h = portal(false);
    expect(
      await reasonOf(
        h.applications.create(
          networkOwner(NETWORK),
          { name: 'x', description: null, apiPlanId: PLAN, apiVersion: '1' },
          ACTOR,
        ),
      ),
    ).toBe('access_denied');
  });

  it('answers another owner’s application as not found — another network, or a business', async () => {
    const h = portal();
    await expect(h.applications.owned(networkOwner(NETWORK), NETWORK_APP)).resolves.toMatchObject({
      id: NETWORK_APP,
    });
    for (const [owner, applicationId] of [
      [networkOwner(NETWORK), OTHER_NETWORK_APP],
      [networkOwner(NETWORK), BUSINESS_APP],
      [networkOwner(OTHER_NETWORK), NETWORK_APP],
      // A business id that happened to equal the network's id still owns nothing of it.
      [businessOwner(NETWORK), NETWORK_APP],
      [businessOwner(BUSINESS), NETWORK_APP],
    ] as const) {
      expect(await reasonOf(h.applications.owned(owner, applicationId))).toBe('not_found');
      expect(await reasonOf(h.credentials.keys(owner, applicationId))).toBe('not_found');
    }
  });
});

/* -------------------------------------------------------------- credentials */

describe('a network’s credentials never carry leads:read', () => {
  it('refuses the scope as not_for_owner even when the tier sells it, and mints nothing', async () => {
    const h = portal();
    const error = await h.credentials
      .createKey(
        networkOwner(NETWORK),
        NETWORK_APP,
        { name: 'k', scopes: ['places:read', 'leads:read'], allowedCidrs: [] },
        ACTOR,
      )
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicApiRejectedError);
    expect((error as PublicApiRejectedError).details?.['fieldErrors']).toEqual([
      { field: 'scopes.1', code: 'not_for_owner', message: 'A network cannot hold leads:read.' },
    ]);
    expect(
      await reasonOf(
        h.credentials.createClient(
          networkOwner(NETWORK),
          NETWORK_APP,
          { name: 'c', scopes: ['leads:read'] },
          ACTOR,
        ),
      ),
    ).toBe('invalid');
    expect(h.store.keys).toEqual([]);
  });

  it('mints the public scopes for a network, and leads:read for a business as before', async () => {
    const h = portal();
    const network = await h.credentials.createKey(
      networkOwner(NETWORK),
      NETWORK_APP,
      { name: 'k', scopes: ['places:read', 'events:read', 'products:read'], allowedCidrs: [] },
      ACTOR,
    );
    expect(network.key.scopes).toEqual(['places:read', 'events:read', 'products:read']);
    const business = await h.credentials.createKey(
      businessOwner(BUSINESS),
      BUSINESS_APP,
      { name: 'k', scopes: ['leads:read'], allowedCidrs: [] },
      ACTOR,
    );
    expect(business.key.scopes).toEqual(['leads:read']);
  });
});

/* ------------------------------------------------------------------ gateway */

const KEY = mintPrefixedSecret('jk_');

function keyRow(scopes: PublicApiScope[]): ApiKeyRow {
  return {
    id: 'key-n',
    applicationId: NETWORK_APP,
    name: 'old',
    prefix: KEY.token.slice(0, 11),
    scopes,
    allowedCidrs: [],
    status: 'active',
    lastUsedAt: new Date(),
    createdBy: null,
    createdAt: new Date(),
    revokedAt: null,
  };
}

function gatewayFor(application: ApiApplicationRow, scopes: PublicApiScope[]) {
  const store = {
    keyByHash: async () => ({ credential: keyRow(scopes), application, plan: ALL_FOUR }),
    touchKey: async () => undefined,
  } as unknown as PublicApiStore;
  const access = { cached: vi.fn(async () => ({ allowed: true, country: null })) };
  const config = fakeConfig({ ...DEFAULT_CONFIG });
  const resolver = new ApiCallerResolver(
    store,
    new OauthTokenService(store, config, new FakeRedis()),
    access as never,
    config,
  );
  return { resolver, access };
}

describe('the gateway with a network key', () => {
  it('narrows a key that somehow carries leads:read, and asks access of the network', async () => {
    // A row written before the rule, or by hand: the gateway does not trust it.
    const network = applicationRow({ id: NETWORK_APP, businessId: null, networkId: NETWORK });
    const h = gatewayFor(network, ['places:read', 'leads:read']);
    const { caller } = await h.resolver.resolve(KEY.token, undefined);
    expect(caller.scopes).toEqual(['places:read']);
    expect(h.access.cached).toHaveBeenCalledWith(networkOwner(NETWORK));
  });

  it('leaves a business key exactly as it was — leads included', async () => {
    const h = gatewayFor(applicationRow({ id: BUSINESS_APP }), ['places:read', 'leads:read']);
    const { caller } = await h.resolver.resolve(KEY.token, undefined);
    expect(caller.scopes).toEqual(['places:read', 'leads:read']);
    expect(h.access.cached).toHaveBeenCalledWith(businessOwner(BUSINESS));
  });

  it('never asks the leads port for a caller with no business, whatever its scopes say', async () => {
    const leads = { list: vi.fn(), get: vi.fn() };
    const resources = new PublicResourcesService(
      {} as never,
      {} as never,
      leads as never,
      fakeConfig({ ...DEFAULT_CONFIG }),
    );
    const caller: ApiCaller = {
      application: applicationRow({ id: NETWORK_APP, businessId: null, networkId: NETWORK }),
      plan: ALL_FOUR,
      scopes: ['leads:read'],
      credential: { kind: 'key', id: 'k', lastUsedAt: null },
    };
    expect(await reasonOf(resources.list(caller, 'leads', {}))).toBe('scope');
    expect(await reasonOf(resources.get(caller, 'leads', BUSINESS))).toBe('scope');
    expect(leads.list).not.toHaveBeenCalled();
    expect(leads.get).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ billing */

const PAYER = NETWORK_ADMIN;

class Billing {
  readonly charges: ApiChargeRequest[] = [];
  hasSavedMethod = async () => true;
  chargeSaved = async (request: ApiChargeRequest) => {
    this.charges.push(request);
    return { status: 'succeeded' as const, transactionId: 'tx-1' };
  };
  checkout = async () => ({ transactionId: 'tx-2', status: 'pending' as const, clientSecret: 's' });
  refund = async () => undefined;
  statusOf = async () => null;
}

function billingWorld() {
  const { rbac } = rbacWorld();
  const store = new FakeBillingStore();
  const billing = new Billing();
  const providers = { describe: vi.fn(async () => new Map()) };
  const apps = new ApplicationsStore();
  const invoices = new ApiInvoiceService(
    store as unknown as ApiBillingStore,
    {
      findApplication: apps.findApplication,
      findPlan: async () => planRow({ priceMinor: 2_500 }),
    } as unknown as PublicApiStore,
    { paymentFailed: async () => undefined } as unknown as ApiBillingAnnouncer,
    billing,
    providers as never,
  );
  const accounts = new ApiBillingAccountService(store as unknown as ApiBillingStore, rbac, billing);
  return { store, billing, providers, invoices, accounts };
}

describe('who pays for a network’s API use', () => {
  it('is a Network Admin of that network — never another network’s, a member group’s organizer or a business owner', async () => {
    const h = billingWorld();
    for (const stranger of [OTHER_NETWORK_ADMIN, GROUP_ORGANIZER, BUSINESS_OWNER]) {
      expect(await reasonOf(h.accounts.setBillingMember(networkOwner(NETWORK), stranger))).toBe(
        'billing_member_not_allowed',
      );
    }
    expect(await h.accounts.setBillingMember(networkOwner(NETWORK), PAYER)).toEqual({
      ownerType: 'network',
      businessId: null,
      networkId: NETWORK,
      billingUserId: PAYER,
      hasPaymentMethod: true,
      pastDueApplicationIds: [],
    });
    // A business's billing member is still asked for `permission.billing.manage` at the business.
    expect(await reasonOf(h.accounts.setBillingMember(businessOwner(BUSINESS), PAYER))).toBe(
      'billing_member_not_allowed',
    );
  });

  it('raises a network’s invoice to its own payer and charges it with no business and no region', async () => {
    const h = billingWorld();
    await h.store.upsertAccount(networkOwner(NETWORK), PAYER);
    // A business whose id equals the network's has a payer of its own, never used for N.
    await h.store.upsertAccount(businessOwner(NETWORK), BUSINESS_OWNER);
    const raised = await h.invoices.raise(monthRow({ applicationId: NETWORK_APP }));
    expect(raised).toMatchObject({ networkId: NETWORK, businessId: null, billingUserId: PAYER });
    await h.invoices.charge(raised as never);
    expect(h.billing.charges).toEqual([
      expect.objectContaining({
        payerUserId: PAYER,
        businessId: null,
        region: null,
        metadata: expect.objectContaining({ network_id: NETWORK }),
      }),
    ]);
    expect(h.providers.describe).not.toHaveBeenCalled();
    expect((await h.accounts.invoices(networkOwner(NETWORK))).map((row) => row.id)).toEqual([
      raised?.id,
    ]);
    expect(await h.accounts.invoices(networkOwner(OTHER_NETWORK))).toEqual([]);
    expect(await h.accounts.invoices(businessOwner(NETWORK))).toEqual([]);
  });

  it('lets nobody but the network pay its failed invoice by hand', async () => {
    const h = billingWorld();
    const raised = await h.invoices.raise(monthRow({ applicationId: NETWORK_APP }));
    await h.store.markFailed(raised?.id ?? '', 'no_billing_member');
    for (const owner of [networkOwner(OTHER_NETWORK), businessOwner(NETWORK)]) {
      expect(await reasonOf(h.invoices.payByHand(owner, raised?.id ?? '', PAYER, undefined))).toBe(
        'not_found',
      );
    }
    await expect(
      h.invoices.payByHand(networkOwner(NETWORK), raised?.id ?? '', PAYER, undefined),
    ).resolves.toMatchObject({ transactionId: 'tx-2' });
  });
});

/* -------------------------------------------------------------------- abuse */

describe('the abuse scan with a network’s application', () => {
  it('records the finding against the network and files only the business’s (q923)', async () => {
    const store = new FakeBillingStore();
    const day = '2026-09-10';
    store.signals.push(
      {
        applicationId: NETWORK_APP,
        businessId: null,
        networkId: NETWORK,
        day,
        signal: 'rate_limited',
        count: 9,
      },
      { applicationId: BUSINESS_APP, businessId: BUSINESS, day, signal: 'rate_limited', count: 9 },
    );
    const filed: TrustDetectionInput[] = [];
    const values: Record<string, unknown> = {
      'public_api.abuse_thresholds': { burst: 5, scrape: null },
      'public_api.abuse_report_reason': 'api_abuse',
    };
    const scan = new ApiAbuseScanService(
      store as unknown as ApiBillingStore,
      { get: async (key: string) => values[key] } as never,
      {
        open: async (input: TrustDetectionInput) => {
          filed.push(input);
          return { caseId: 'case-1', opened: true };
        },
      },
    );
    expect(await scan.scan(new Date(`${day}T12:00:00.000Z`))).toMatchObject({
      findings: 2,
      filed: 1,
    });
    expect(filed.map((input) => [input.entityType, input.entityId])).toEqual([
      ['business', BUSINESS],
    ]);
    expect(
      store.detections.map((row) => [row.applicationId, row.businessId, row.networkId, row.caseId]),
    ).toEqual([
      [NETWORK_APP, null, NETWORK, null],
      [BUSINESS_APP, BUSINESS, null, 'case-1'],
    ]);
  });
});

/* --------------------------------------------------------------- notices */

describe('the billing notices for a network', () => {
  it('name the network, and a network that cannot be read generically', async () => {
    const { owners } = rbacWorld();
    const notifications = { trigger: vi.fn(async () => undefined) };
    const announcer = new ApiBillingAnnouncer(notifications as never, {} as never, owners);
    const alert = {
      recipientUserId: PAYER,
      owner: networkOwner(NETWORK),
      applicationId: NETWORK_APP,
      applicationName: 'Sync',
      month: '2026-09',
      percent: 80,
      calls: 800,
      includedCalls: 1000,
    };
    await announcer.usageAlert(alert);
    await announcer.usageAlert({ ...alert, owner: networkOwner(BUSINESS) });
    const names = notifications.trigger.mock.calls.map(
      (call) =>
        (call as unknown as [{ variables: { businessName: string } }])[0].variables.businessName,
    );
    expect(names).toEqual(['Hikers United', 'Your network']);
  });
});

/* ------------------------------------------------------------------- routes */

const NETWORK_MANAGE = 'permission.network.manage';

function handlersOf(controller: { prototype: object }): string[] {
  return Object.getOwnPropertyNames(controller.prototype).filter((name) => name !== 'constructor');
}

describe('/networks/:networkId/developer', () => {
  it('asks permission.network.manage at the path’s network on every route, and no @Requires', () => {
    for (const controller of [NetworkDeveloperController, NetworkDeveloperBillingController]) {
      expect(Reflect.getMetadata(PATH_METADATA, controller)).toBe('networks/:networkId/developer');
      const prototype = controller.prototype as unknown as Record<string, object>;
      for (const handler of handlersOf(controller)) {
        const method = prototype[handler] as object;
        expect(Reflect.getMetadata(PERMISSIONS_KEY, method), handler).toEqual([NETWORK_MANAGE]);
        expect(Reflect.getMetadata(PERMISSION_SCOPE_KEY, method), handler).toBe('networkId');
        expect(Reflect.getMetadata(REQUIRES_KEY, method), handler).toBeUndefined();
      }
    }
  });

  it('is held by the network’s own admins only — the real RbacService', async () => {
    const { rbac } = rbacWorld();
    expect(await rbac.can(NETWORK_ADMIN, NETWORK_MANAGE, NETWORK)).toBe(true);
    for (const [userId, scope] of [
      [NETWORK_ADMIN, OTHER_NETWORK],
      [OTHER_NETWORK_ADMIN, NETWORK],
      [GROUP_ORGANIZER, NETWORK],
      [BUSINESS_OWNER, NETWORK],
      [FOUNDER, NETWORK],
    ] as const) {
      expect(await rbac.can(userId, NETWORK_MANAGE, scope), `${userId} at ${scope}`).toBe(false);
    }
  });

  it('hands every service the path’s network as the owner', async () => {
    const applications = {
      list: vi.fn(async (): Promise<ApiApplication[]> => []),
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({})),
      owned: vi.fn(async () => ({})),
    };
    const credentials = {
      keys: vi.fn(async () => []),
      clients: vi.fn(async () => []),
      createKey: vi.fn(async () => ({})),
      createClient: vi.fn(async () => ({})),
      revoke: vi.fn(async () => undefined),
    };
    const access = { decide: vi.fn(async () => ({ allowed: true, country: null })) };
    const controller = new NetworkDeveloperController(
      { onSale: vi.fn(async () => []) } as never,
      applications as never,
      credentials as never,
      { report: vi.fn(async () => ({})) } as never,
      access as never,
      fakeConfig({ ...DEFAULT_CONFIG }),
    );
    const principal = { id: ACTOR } as never;
    const app = { networkId: NETWORK, applicationId: NETWORK_APP } as never;
    const cred = { networkId: NETWORK, applicationId: NETWORK_APP, credentialId: 'k' } as never;
    const owner = networkOwner(NETWORK);

    expect((await controller.rules(NETWORK)).access.allowed).toBe(true);
    expect(access.decide).toHaveBeenCalledWith(owner);
    await controller.applicationsOf(NETWORK);
    expect(applications.list).toHaveBeenCalledWith(owner);
    await controller.create(NETWORK, principal, { name: 'x' } as never);
    expect(applications.create).toHaveBeenCalledWith(owner, { name: 'x' }, ACTOR);
    await controller.update(app, { name: 'y' } as never);
    expect(applications.update).toHaveBeenCalledWith(owner, NETWORK_APP, { name: 'y' });
    await controller.usageOf(app, { month: '2026-09' } as never);
    expect(applications.owned).toHaveBeenCalledWith(owner, NETWORK_APP);
    await controller.keys(app);
    await controller.clients(app);
    await controller.createKey(app, principal, { name: 'k' } as never);
    await controller.createClient(app, principal, { name: 'c' } as never);
    await controller.revokeKey(cred, principal);
    await controller.revokeClient(cred, principal);
    expect(credentials.keys).toHaveBeenCalledWith(owner, NETWORK_APP);
    expect(credentials.clients).toHaveBeenCalledWith(owner, NETWORK_APP);
    expect(credentials.createKey).toHaveBeenCalledWith(owner, NETWORK_APP, { name: 'k' }, ACTOR);
    expect(credentials.createClient).toHaveBeenCalledWith(owner, NETWORK_APP, { name: 'c' }, ACTOR);
    expect(credentials.revoke.mock.calls).toEqual([
      ['key', owner, NETWORK_APP, 'k', ACTOR],
      ['client', owner, NETWORK_APP, 'k', ACTOR],
    ]);

    const accounts = {
      view: vi.fn(async () => ({})),
      setBillingMember: vi.fn(async () => ({})),
      invoices: vi.fn(async () => []),
    };
    const invoices = { payByHand: vi.fn(async () => ({})) };
    const billing = new NetworkDeveloperBillingController(accounts as never, invoices as never);
    await billing.billing(NETWORK);
    await billing.becomeBillingMember(NETWORK, principal);
    await billing.listInvoices(NETWORK);
    await billing.payInvoice({ networkId: NETWORK, invoiceId: 'inv' } as never, principal, {
      paymentMethodId: 'pm',
    } as never);
    expect(accounts.view).toHaveBeenCalledWith(owner);
    expect(accounts.setBillingMember).toHaveBeenCalledWith(owner, ACTOR);
    expect(accounts.invoices).toHaveBeenCalledWith(owner);
    expect(invoices.payByHand).toHaveBeenCalledWith(owner, 'inv', ACTOR, 'pm');
  });
});
