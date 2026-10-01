/**
 * The public API's HTTP edges (P91 · `MON-3`): the admin console, the
 * developer portal, the billing routes, the OAuth token endpoint, the public
 * resource routes and the per-tier documents.
 *
 * The controllers decide little, and what they decide is tested here: which
 * refusal becomes which status (`toHttpException` for every reason, and
 * commerce's pay-by-hand refusals), a missing application is a 404 before any
 * read of its children, page defaults, the OAuth client's credentials from the
 * body **or** HTTP Basic (RFC 6749 §2.3.1), and the document's server URL
 * with its trailing slashes trimmed.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { PUBLIC_API_REJECT_REASONS } from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { ApiBillingRejectedError } from '../../../../src/modules/commerce/api-billing/api-billing.port.js';
import type { Principal } from '../../../../src/modules/identity/identity.types.js';
import { AdminApiBillingController } from '../../../../src/modules/monetization/public-api/controllers/admin-api-billing.controller.js';
import { AdminApiController } from '../../../../src/modules/monetization/public-api/controllers/admin-api.controller.js';
import { DeveloperBillingController } from '../../../../src/modules/monetization/public-api/controllers/developer-billing.controller.js';
import { DeveloperDocsController } from '../../../../src/modules/monetization/public-api/controllers/developer-docs.controller.js';
import { DeveloperController } from '../../../../src/modules/monetization/public-api/controllers/developer.controller.js';
import { PublicApiController } from '../../../../src/modules/monetization/public-api/controllers/public-api.controller.js';
import { PublicOauthController } from '../../../../src/modules/monetization/public-api/controllers/public-oauth.controller.js';
import {
  PublicApiRejectedError,
  accessDenied,
  toHttpException,
  translatePublicApiError,
} from '../../../../src/modules/monetization/public-api/public-api.errors.js';
import type { ApiCaller } from '../../../../src/modules/monetization/public-api/public-api.types.js';
import {
  toApiAbuseDetection,
  toApiInvoice,
  toApiKey,
  toApiOauthClient,
  toApiPlan,
  toApiUsageMonth,
} from '../../../../src/modules/monetization/public-api/public-api.views.js';
import { monthRow } from './support/billing-fakes.js';
import {
  ACTOR,
  APPLICATION,
  BUSINESS,
  DEFAULT_CONFIG,
  PLAN,
  applicationRow,
  fakeConfig,
  planRow,
} from './support/public-api-fakes.js';
import { callsOf } from '../support/mock-args.js';

const principal = { id: ACTOR } as Principal;
const AT = new Date('2026-09-01T00:00:00.000Z');

const KEY_ROW = {
  id: 'key-1',
  applicationId: APPLICATION,
  name: 'server',
  prefix: 'jk_abc',
  scopes: ['places:read' as const],
  allowedCidrs: ['10.0.0.0/8'],
  status: 'active' as const,
  lastUsedAt: AT,
  createdBy: ACTOR,
  createdAt: AT,
  revokedAt: null,
};

const CLIENT_ROW = {
  id: 'client-1',
  applicationId: APPLICATION,
  name: 'oauth',
  clientId: 'cid',
  secretHash: 'hash',
  scopes: ['places:read' as const],
  status: 'revoked' as const,
  createdBy: ACTOR,
  createdAt: AT,
  revokedAt: AT,
};

const INVOICE_ROW = {
  id: 'inv-1',
  applicationId: APPLICATION,
  month: '2026-08',
  businessId: BUSINESS,
  networkId: null,
  apiPlanId: PLAN,
  planPriceMinor: 100,
  overageCalls: 0,
  overageAmountMinor: 0,
  amountMinor: 100,
  currency: 'USD' as const,
  billingUserId: null,
  status: 'paid' as const,
  attempts: 1,
  transactionId: 'tx',
  lastError: null,
  paidAt: AT,
  createdAt: AT,
  updatedAt: AT,
};

async function thrown(work: Promise<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected a throw');
}

describe('toHttpException and translatePublicApiError', () => {
  it('answers every refusal with a 4xx or 503 carrying its reason', () => {
    const expected: Record<string, number> = {
      not_found: 404,
      invalid: 422,
      bad_cursor: 400,
      invalid_credential: 401,
      past_due: 402,
      billing_member_not_allowed: 403,
      access_denied: 403,
      scope: 403,
      suspended: 403,
      address_not_allowed: 403,
      version_retired: 403,
      rate_limited: 429,
      unmetered: 503,
      slug_taken: 409,
      plan_unavailable: 409,
      version_unsupported: 409,
      limit_reached: 409,
      not_payable: 409,
      wrong_state: 409,
    };
    for (const reason of PUBLIC_API_REJECT_REASONS) {
      const http = toHttpException(new PublicApiRejectedError(reason, 'x', { extra: 1 }));
      expect(http.getStatus(), reason).toBe(expected[reason]);
      expect(http.getResponse()).toMatchObject({ reason, message: 'x', extra: 1 });
    }
    expect(toHttpException(new PublicApiRejectedError('invalid', 'x'))).toBeInstanceOf(
      UnprocessableEntityException,
    );
  });

  it('builds an access denial with and without an upgrade path', () => {
    expect(accessDenied('business', 'plan', 'business-pro').details).toEqual({
      denied: 'plan',
      upgradePath: 'business-pro',
    });
    expect(accessDenied('network', 'flag').details).toEqual({ denied: 'flag' });
  });

  it('maps commerce’s pay-by-hand refusals and rethrows anything else', async () => {
    const fail = (error: unknown) =>
      thrown(
        translatePublicApiError(async () => {
          throw error;
        }),
      );
    expect(await fail(new ApiBillingRejectedError('not_configured', 'x'))).toBeInstanceOf(
      ServiceUnavailableException,
    );
    expect(await fail(new ApiBillingRejectedError('unknown_method', 'x'))).toBeInstanceOf(
      NotFoundException,
    );
    expect(await fail(new ApiBillingRejectedError('payments_frozen', 'x'))).toBeInstanceOf(
      ForbiddenException,
    );
    expect(await fail(new PublicApiRejectedError('scope', 'x'))).toBeInstanceOf(ForbiddenException);
    const plain = new Error('boom');
    expect(await fail(plain)).toBe(plain);
    expect(await translatePublicApiError(async () => 7)).toBe(7);
  });
});

describe('public-api views', () => {
  it('maps plans, keys, clients, months, invoices and detections to the wire', () => {
    expect(toApiPlan(planRow())).toMatchObject({ id: PLAN, createdAt: expect.any(String) });
    expect(toApiKey(KEY_ROW)).toMatchObject({ lastUsedAt: AT.toISOString(), revokedAt: null });
    expect(toApiKey({ ...KEY_ROW, lastUsedAt: null, revokedAt: AT })).toMatchObject({
      lastUsedAt: null,
      revokedAt: AT.toISOString(),
    });
    expect(toApiOauthClient(CLIENT_ROW)).toMatchObject({ revokedAt: AT.toISOString() });
    expect(toApiOauthClient({ ...CLIENT_ROW, revokedAt: null }).revokedAt).toBeNull();
    expect(toApiUsageMonth(monthRow())).toMatchObject({ month: '2026-08', calls: 1004 });
    expect(toApiInvoice(INVOICE_ROW).paidAt).toBe(AT.toISOString());
    expect(toApiInvoice({ ...INVOICE_ROW, paidAt: null }).paidAt).toBeNull();
    expect(
      toApiAbuseDetection({
        id: 'd',
        applicationId: APPLICATION,
        businessId: BUSINESS,
        networkId: null,
        day: '2026-09-01',
        kind: 'burst',
        observed: 9,
        threshold: 5,
        caseId: null,
        createdAt: AT,
      }),
    ).toMatchObject({ kind: 'burst', createdAt: AT.toISOString() });
  });
});

function buildAdminApiController() {
  const plans = {
    list: vi.fn(async () => []),
    create: vi.fn(async () => ({ id: PLAN })),
    update: vi.fn(async () => ({ id: PLAN })),
    setStatus: vi.fn(async () => ({ id: PLAN })),
  };
  const applications = {
    suspend: vi.fn(async () => ({ id: APPLICATION })),
    reinstate: vi.fn(async () => ({ id: APPLICATION })),
  };
  const credentials = { adminRevoke: vi.fn(async () => undefined) };
  const usage = {
    report: vi.fn(async () => ({ month: '2026-09' })),
    months: vi.fn(async () => []),
  };
  const store = {
    adminApplications: vi.fn(async () => ({ items: [applicationRow()], total: 1 })),
    findApplication: vi.fn(
      async () => applicationRow() as ReturnType<typeof applicationRow> | null,
    ),
    keysOf: vi.fn(async () => [KEY_ROW]),
    clientsOf: vi.fn(async () => [CLIENT_ROW]),
  };
  const controller = new AdminApiController(
    plans as never,
    applications as never,
    credentials as never,
    usage as never,
    store as never,
  );
  return { controller, plans, applications, credentials, usage, store };
}

describe('AdminApiController', () => {
  const PLAN_BODY = {
    slug: 'base',
    name: 'Base',
    description: null,
    includedCallsPerMonth: 1,
    rateLimitPerMinute: 1,
    scopes: [],
    fields: {},
    priceMinor: 0,
    currency: 'USD',
  };

  it('delegates plan reads and writes with the actor', async () => {
    const h = buildAdminApiController();
    await h.controller.plansList({ status: 'active' } as never);
    expect(h.plans.list).toHaveBeenCalledWith('active');
    await h.controller.createPlan(principal, PLAN_BODY as never);
    expect(h.plans.create).toHaveBeenCalledWith(expect.objectContaining({ slug: 'base' }), ACTOR);
    await h.controller.updatePlan(principal, { planId: PLAN }, PLAN_BODY as never);
    expect(h.plans.update).toHaveBeenCalledWith(PLAN, expect.anything(), ACTOR);
    await h.controller.setPlanStatus(principal, { planId: PLAN }, { status: 'retired' } as never);
    expect(h.plans.setStatus).toHaveBeenCalledWith(PLAN, 'retired', ACTOR);
  });

  it('turns a plan refusal into its status', async () => {
    const h = buildAdminApiController();
    h.plans.create.mockRejectedValueOnce(new PublicApiRejectedError('slug_taken', 'x'));
    expect(await thrown(h.controller.createPlan(principal, PLAN_BODY as never))).toBeInstanceOf(
      ConflictException,
    );
  });

  it('pages applications with the defaults, or the numbers given', async () => {
    const h = buildAdminApiController();
    expect(await h.controller.applicationsList({} as never)).toMatchObject({ total: 1 });
    expect(h.store.adminApplications).toHaveBeenLastCalledWith({
      businessId: undefined,
      status: undefined,
      limit: 50,
      offset: 0,
    });
    await h.controller.applicationsList({ limit: 5, offset: 10, status: 'active' } as never);
    expect(h.store.adminApplications).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 5, offset: 10, status: 'active' }),
    );
  });

  it('reads an application and its children', async () => {
    const h = buildAdminApiController();
    const params = { applicationId: APPLICATION };
    expect((await h.controller.application(params)).id).toBe(APPLICATION);
    expect(await h.controller.applicationKeys(params)).toHaveLength(1);
    expect(await h.controller.applicationClients(params)).toHaveLength(1);
    await h.controller.applicationUsage(params, { month: '2026-09' } as never);
    expect(h.usage.report).toHaveBeenCalledWith(APPLICATION, '2026-09');
    await h.controller.applicationMonths(params);
    expect(h.usage.months).toHaveBeenCalledWith(APPLICATION);
  });

  it('404s an application that does not exist before reading its children', async () => {
    const h = buildAdminApiController();
    h.store.findApplication.mockResolvedValue(null);
    const params = { applicationId: APPLICATION };
    expect(await thrown(h.controller.applicationKeys(params))).toBeInstanceOf(NotFoundException);
    expect(h.store.keysOf).not.toHaveBeenCalled();
  });

  it('suspends, reinstates and revokes through the services', async () => {
    const h = buildAdminApiController();
    const params = { applicationId: APPLICATION };
    await h.controller.suspend(principal, params, { reason: 'abuse' } as never);
    expect(h.applications.suspend).toHaveBeenCalledWith(APPLICATION, 'abuse', ACTOR);
    await h.controller.reinstate(principal, params);
    expect(h.applications.reinstate).toHaveBeenCalledWith(APPLICATION, ACTOR);
    await h.controller.revokeKey(principal, { credentialId: 'key-1' });
    expect(h.credentials.adminRevoke).toHaveBeenCalledWith('key', 'key-1', ACTOR);
    await h.controller.revokeClient(principal, { credentialId: 'client-1' });
    expect(h.credentials.adminRevoke).toHaveBeenLastCalledWith('client', 'client-1', ACTOR);
  });
});

describe('AdminApiBillingController', () => {
  it('pages invoices and detections with defaults', async () => {
    const store = {
      adminInvoices: vi.fn(async () => ({ items: [INVOICE_ROW], total: 1 })),
      detections: vi.fn(async () => ({ items: [], total: 0 })),
    };
    const controller = new AdminApiBillingController(store as never);
    expect((await controller.invoices({} as never)).items[0]?.id).toBe('inv-1');
    expect(store.adminInvoices).toHaveBeenCalledWith({
      status: undefined,
      businessId: undefined,
      limit: 50,
      offset: 0,
    });
    await controller.invoices({ limit: 1, offset: 2 } as never);
    expect(store.adminInvoices).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 1, offset: 2 }),
    );
    expect(await controller.detections({} as never)).toEqual({ items: [], total: 0 });
    await controller.detections({ applicationId: APPLICATION, limit: 3, offset: 4 } as never);
    expect(store.detections).toHaveBeenLastCalledWith({
      applicationId: APPLICATION,
      limit: 3,
      offset: 4,
    });
  });
});

function buildDeveloperController() {
  const plans = { onSale: vi.fn(async () => []) };
  const applications = {
    list: vi.fn(async () => []),
    create: vi.fn(async () => ({ id: APPLICATION })),
    update: vi.fn(async () => ({ id: APPLICATION })),
    owned: vi.fn(async () => applicationRow()),
  };
  const credentials = {
    keys: vi.fn(async () => []),
    createKey: vi.fn(async () => ({ secret: 's' })),
    revoke: vi.fn(async () => undefined),
    clients: vi.fn(async () => []),
    createClient: vi.fn(async () => ({ clientSecret: 's' })),
  };
  const usage = { report: vi.fn(async () => ({ month: '2026-09' })) };
  const controller = new DeveloperController(
    plans as never,
    applications as never,
    credentials as never,
    usage as never,
    { decide: vi.fn() } as never,
    fakeConfig({ ...DEFAULT_CONFIG }),
  );
  return { controller, plans, applications, credentials, usage };
}

/** P100h · the business routes hand every service the business as an owner. */
const OWNER = { type: 'business', id: BUSINESS } as const;

describe('DeveloperController', () => {
  it('delegates every portal route with the business and the actor', async () => {
    const h = buildDeveloperController();
    const app = { businessId: BUSINESS, applicationId: APPLICATION };
    const cred = { ...app, credentialId: 'key-1' };
    await h.controller.onSale();
    expect(h.plans.onSale).toHaveBeenCalled();
    await h.controller.applicationsOf(BUSINESS);
    expect(h.applications.list).toHaveBeenCalledWith(OWNER);
    await h.controller.create(BUSINESS, principal, { name: 'x' } as never);
    expect(h.applications.create).toHaveBeenCalledWith(OWNER, { name: 'x' }, ACTOR);
    await h.controller.update(app as never, { name: 'y' } as never);
    expect(h.applications.update).toHaveBeenCalledWith(OWNER, APPLICATION, { name: 'y' });
    await h.controller.usageOf(app as never, { month: '2026-09' } as never);
    expect(h.applications.owned).toHaveBeenCalledWith(OWNER, APPLICATION);
    expect(h.usage.report).toHaveBeenCalledWith(APPLICATION, '2026-09');
    await h.controller.keys(app as never);
    await h.controller.createKey(app as never, principal, { name: 'k' } as never);
    expect(h.credentials.createKey).toHaveBeenCalledWith(OWNER, APPLICATION, { name: 'k' }, ACTOR);
    await h.controller.revokeKey(cred as never, principal);
    await h.controller.clients(app as never);
    await h.controller.createClient(app as never, principal, { name: 'c' } as never);
    await h.controller.revokeClient(cred as never, principal);
    expect(h.credentials.revoke).toHaveBeenCalledTimes(2);
    expect(h.credentials.revoke).toHaveBeenCalledWith('key', OWNER, APPLICATION, 'key-1', ACTOR);
    expect(h.credentials.revoke).toHaveBeenLastCalledWith(
      'client',
      OWNER,
      APPLICATION,
      'key-1',
      ACTOR,
    );
  });

  it('answers another business’s application as a 404 on usage', async () => {
    const h = buildDeveloperController();
    h.applications.owned.mockRejectedValueOnce(new PublicApiRejectedError('not_found', 'x'));
    expect(
      await thrown(
        h.controller.usageOf(
          { businessId: BUSINESS, applicationId: APPLICATION } as never,
          {} as never,
        ),
      ),
    ).toBeInstanceOf(NotFoundException);
    expect(h.usage.report).not.toHaveBeenCalled();
  });
});

describe('DeveloperBillingController', () => {
  it('reads the account and invoices, and pays by hand with the chosen method', async () => {
    const accounts = {
      view: vi.fn(async () => ({ businessId: BUSINESS })),
      setBillingMember: vi.fn(async () => ({ businessId: BUSINESS })),
      invoices: vi.fn(async () => []),
    };
    const invoices = {
      payByHand: vi.fn(async () => ({ transactionId: 't', status: 'pending', clientSecret: 's' })),
    };
    const controller = new DeveloperBillingController(accounts as never, invoices as never);
    await controller.billing(BUSINESS);
    expect(accounts.view).toHaveBeenCalledWith(OWNER);
    await controller.becomeBillingMember(BUSINESS, principal);
    expect(accounts.setBillingMember).toHaveBeenCalledWith(OWNER, ACTOR);
    expect(await controller.listInvoices(BUSINESS)).toEqual({ items: [] });
    await controller.payInvoice({ businessId: BUSINESS, invoiceId: 'inv-1' } as never, principal, {
      paymentMethodId: 'pm_1',
    } as never);
    expect(invoices.payByHand).toHaveBeenCalledWith(OWNER, 'inv-1', ACTOR, 'pm_1');

    invoices.payByHand.mockRejectedValueOnce(new ApiBillingRejectedError('not_configured', 'x'));
    expect(
      await thrown(
        controller.payInvoice(
          { businessId: BUSINESS, invoiceId: 'inv-1' } as never,
          principal,
          {} as never,
        ),
      ),
    ).toBeInstanceOf(ServiceUnavailableException);
  });
});

function buildPublicOauthController() {
  const tokens = { grant: vi.fn(async () => ({ access_token: 't' })) };
  return { controller: new PublicOauthController(tokens as never), tokens };
}

const basic = (value: string) => `Basic ${Buffer.from(value, 'utf8').toString('base64')}`;

describe('PublicOauthController', () => {
  it('takes the credentials from the body first', async () => {
    const h = buildPublicOauthController();
    await h.controller.token(
      {
        grant_type: 'client_credentials',
        client_id: 'id',
        client_secret: 'sec',
        scope: 'places:read',
      } as never,
      basic('other:other'),
    );
    expect(h.tokens.grant).toHaveBeenCalledWith({
      clientId: 'id',
      clientSecret: 'sec',
      scope: 'places:read',
    });
  });

  it('reads HTTP Basic, form-decoding both halves', async () => {
    const h = buildPublicOauthController();
    await h.controller.token(
      { grant_type: 'client_credentials' } as never,
      basic('my%20id:s%3Acret'),
    );
    expect(h.tokens.grant).toHaveBeenCalledWith({
      clientId: 'my id',
      clientSecret: 's:cret',
      scope: undefined,
    });
  });

  it('refuses when no credentials can be read', async () => {
    const h = buildPublicOauthController();
    const cases = [
      undefined,
      'Bearer abc',
      basic('no-colon'),
      basic(':secret-only'),
      basic('%E0%A4%A:x'),
    ];
    for (const header of cases) {
      // oxlint-disable-next-line no-await-in-loop -- each header on its own.
      const error = await thrown(
        h.controller.token({ grant_type: 'client_credentials' } as never, header),
      );
      expect(error, String(header)).toBeInstanceOf(UnauthorizedException);
    }
    expect(h.tokens.grant).not.toHaveBeenCalled();
  });
});

function buildPublicApiController() {
  const resources = {
    list: vi.fn(async () => ({ items: [], nextCursor: null })),
    get: vi.fn(async () => ({ id: 'x' })),
  };
  const controller = new PublicApiController(
    resources as never,
    fakeConfig({ ...DEFAULT_CONFIG, 'public_api.base_url': 'https://api.example//' }),
  );
  return { controller, resources };
}

describe('PublicApiController', () => {
  const caller: ApiCaller = {
    application: applicationRow({ apiVersion: '1' }),
    plan: planRow(),
    scopes: ['places:read'],
    credential: { kind: 'oauth', id: 'client-1' },
  };

  it('lists and reads each resource for the caller', async () => {
    const h = buildPublicApiController();
    await h.controller.places(caller, { limit: 5 } as never);
    await h.controller.events(caller, {} as never);
    await h.controller.products(caller, {} as never);
    await h.controller.leads(caller, {} as never);
    expect(callsOf(h.resources.list).map((call) => call[1])).toEqual([
      'places',
      'events',
      'products',
      'leads',
    ]);
    await h.controller.place(caller, { id: 'p' });
    await h.controller.event(caller, { id: 'e' });
    await h.controller.product(caller, { id: 'r' });
    await h.controller.lead(caller, { id: 'l' });
    expect(callsOf(h.resources.get).map((call) => [call[1], call[2]])).toEqual([
      ['places', 'p'],
      ['events', 'e'],
      ['products', 'r'],
      ['leads', 'l'],
    ]);
  });

  it('turns a resource refusal into its status', async () => {
    const h = buildPublicApiController();
    h.resources.list.mockRejectedValueOnce(new PublicApiRejectedError('bad_cursor', 'x'));
    expect(await thrown(h.controller.places(caller, {} as never))).toBeInstanceOf(
      BadRequestException,
    );
  });

  it('serves the caller’s tier document at the trimmed base URL', async () => {
    const h = buildPublicApiController();
    const document = (await h.controller.document(caller)) as {
      servers?: { url: string }[];
    };
    expect(document.servers?.[0]?.url).toBe('https://api.example/api/v1/public');
  });
});

function buildDeveloperDocsController(config: Record<string, unknown> = { ...DEFAULT_CONFIG }) {
  const plans = {
    onSale: vi.fn(async () => []),
    onSaleBySlug: vi.fn(async () => planRow()),
  };
  return { controller: new DeveloperDocsController(plans as never, fakeConfig(config)), plans };
}

describe('DeveloperDocsController', () => {
  it('lists tiers on sale', async () => {
    const h = buildDeveloperDocsController();
    expect(await h.controller.plansOnSale()).toEqual([]);
  });

  it('documents a tier at the newest supported version, or 1 when none is listed', async () => {
    const h = buildDeveloperDocsController({
      ...DEFAULT_CONFIG,
      'api.supported_versions': ['1', '2'],
    });
    const document = (await h.controller.document({ slug: 'base' })) as {
      servers?: { url: string }[];
    };
    expect(document.servers?.[0]?.url).toBe('https://api.example/api/v1/public');
    const empty = buildDeveloperDocsController({ ...DEFAULT_CONFIG, 'api.supported_versions': [] });
    expect(await empty.controller.document({ slug: 'base' })).toBeTypeOf('object');
  });

  it('404s a tier not on sale', async () => {
    const h = buildDeveloperDocsController();
    h.plans.onSaleBySlug.mockRejectedValueOnce(new PublicApiRejectedError('not_found', 'x'));
    expect(await thrown(h.controller.document({ slug: 'nope' }))).toBeInstanceOf(NotFoundException);
  });
});

describe('HttpException statuses used by the gateway', () => {
  it('uses a plain HttpException for 402 and 429', () => {
    expect(toHttpException(new PublicApiRejectedError('past_due', 'x'))).toBeInstanceOf(
      HttpException,
    );
  });
});
