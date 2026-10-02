/**
 * The organization's advertising at its seams (P101i · TASK-101i, `ADS-3`).
 *
 * - The section and its tabs name the key each route asks at the
 *   organization, read from `OrganizationAdsController`'s own decorators.
 * - A contract may be accepted exactly where the contracts' transition table
 *   lets its billing member; a campaign is offered exactly the products the
 *   active contract sells and the subjects each product may promote.
 * - The campaign moves and invoice payment are the listing's actions over an
 *   owner: an organization's are authorised at the organization and sent to
 *   its routes, a form naming both owners or neither reaches nobody, and
 *   `@Requires('enterprise.ads')` is worded by its step, naming no plan.
 * - Accepting a contract and saving a campaign send exactly the body the API
 *   takes — or nothing.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AD_CAMPAIGN_STATUSES,
  AD_CONTRACT_STATUSES,
  AD_INVOICE_PERIODS,
  AdCampaignSchema,
  ENTERPRISE_AD_PRODUCTS,
  ENTERPRISE_AD_PRODUCT_RULES,
  ENTERPRISE_CAMPAIGN_PRODUCTS,
  ENTERPRISE_PRICING_MODELS,
  canTransitionContract,
  permissionsForGrants,
  type AdCampaign,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const revalidatePath = vi.fn();
const requireOrganizationPermission = vi.fn();
const requireMembership = vi.fn();

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => undefined,
}));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: 'csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: async () => undefined,
  };
});
vi.mock('@/lib/server/memberships', () => ({
  requireMembership: (...args: unknown[]) => requireMembership(...args),
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({ requireGroupPermission: vi.fn() }));
vi.mock('@/lib/server/networks', () => ({ requireNetworkPermission: vi.fn() }));
vi.mock('@/lib/server/business', () => ({ businessDetail: vi.fn() }));
vi.mock('@/lib/server/organizations', () => ({
  requireOrganizationPermission: (...args: unknown[]) => requireOrganizationPermission(...args),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const ads = await import('@/actions/ads.actions');
const orgAds = await import('@/actions/organization-ads.actions');
const owners = await import('@/lib/ads-owner');
const view = await import('@/lib/organization-ads');
const nav = await import('@/lib/organization-nav');

const ORG = '11111111-2222-4333-8444-555555555555';
const BUSINESS = '22222222-2222-4333-8444-777777777777';
const SHOP = '44444444-2222-4333-8444-666666666666';
const CAMPAIGN = '55555555-5555-4555-8555-555555555555';
const CONTRACT = '66666666-6666-4666-8666-666666666666';
const INVOICE = '77777777-7777-4777-8777-777777777777';
const AUDIENCE = '88888888-8888-4888-8888-888888888888';
const KEY = 'b4f6a1c2-0d3e-4f5a-9b8c-7d6e5f4a3b2c';

const CAMPAIGN_ROW: AdCampaign = {
  id: CAMPAIGN,
  owner: { type: 'organization', id: ORG },
  kind: 'enterprise',
  status: 'draft',
  name: 'Soho brand',
  objective: 'awareness',
  subject: { type: 'organization', id: ORG },
  placements: ['search'],
  targeting: {
    countries: [],
    locationIds: [],
    keywords: [],
    categoryIds: [],
    interests: [],
    platforms: [],
  },
  bidModel: null,
  bidMinor: null,
  dailyBudgetMinor: null,
  monthlyBudgetMinor: null,
  pacing: 'even',
  limits: { impressionsPerDay: null, clicksPerDay: null },
  currency: 'GBP',
  timezone: 'Europe/London',
  startsAt: null,
  endsAt: null,
  enterpriseProduct: 'showcase',
  audienceId: null,
  packageId: null,
  priceMinor: null,
  creative: {
    headline: 'Fresh every morning',
    body: null,
    imageMediaId: null,
    cta: 'learn_more',
    reviewStatus: 'pending',
    reviewNote: null,
    quality: 1,
  },
  statusNote: null,
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function denial(reason: string): InstanceType<typeof ApiError> {
  return new ApiError(403, {
    code: 'forbidden',
    message: 'Denied.',
    fieldErrors: [],
    details: { reason },
  });
}

const api = (path: string): string =>
  readFileSync(resolve(import.meta.dirname, '../../../api/src/modules', path), 'utf8');
const messages = (locale: string): Record<string, unknown> =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
  ) as Record<string, unknown>;
function dig(tree: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (node, key) =>
        typeof node === 'object' && node !== null
          ? (node as Record<string, unknown>)[key]
          : undefined,
      tree,
    );
}

beforeEach(() => {
  apiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  requireOrganizationPermission.mockReset();
  requireOrganizationPermission.mockResolvedValue({ ok: true, token: 'token', organization: {} });
  requireMembership.mockReset();
  requireMembership.mockResolvedValue({ ok: true, token: 'token', membership: {} });
});

/* --------------------------------------------------------------- the section */

describe('the advertising section', () => {
  it('opens on either half, and each tab names the key its routes ask', () => {
    expect(nav.ORGANIZATION_NAV.find((node) => node.segment === 'ads')?.anyOf).toEqual([
      'permission.marketing.manage',
      'permission.billing.manage',
    ]);
    const tabs = (permissions: string[]) =>
      view.visibleOrganizationAdsTabs(permissions).map((tab) => tab.segment);
    expect(tabs(['permission.marketing.manage'])).toEqual([
      '',
      'new',
      'contracts',
      'audiences',
      'attribution',
    ]);
    expect(tabs(['permission.billing.manage'])).toEqual(['invoices']);

    const controller = api('ads/enterprise/organization-ads.controller.ts');
    expect(controller).toContain(`const MARKETING = '${owners.ADS_MARKETING}'`);
    expect(controller).toContain(`const BILLING = '${owners.ADS_BILLING}'`);
    const gates = [
      ...controller.matchAll(
        /@(Get|Post|Put)\('([^']*)'\)\s*(?:@HttpCode\([^)]*\)\s*)?@RequiresPermission\((\w+)/gu,
      ),
    ].map((match) => `${match[2] ?? ''} ${match[3] ?? ''}`);
    expect(gates).toEqual(
      expect.arrayContaining([
        'contracts MARKETING',
        'contracts/:contractId/accept BILLING',
        'campaigns MARKETING',
        'invoices BILLING',
        'invoices/:invoiceId/pay BILLING',
      ]),
    );
  });

  it('is drawn to an Owner whole, to Marketing without invoices, to Billing Only as invoices', () => {
    const at = (role: string) => permissionsForGrants([{ role, scopeId: ORG }]);
    const tabs = (role: string) =>
      view.visibleOrganizationAdsTabs(at(role)).map((tab) => tab.segment);
    expect(
      nav.visibleOrganizationNodes(at('business.owner')).map((node) => node.segment),
    ).toContain('ads');
    expect(tabs('business.owner')).toEqual([
      '',
      'new',
      'contracts',
      'audiences',
      'attribution',
      'invoices',
    ]);
    expect(tabs('business.marketing')).toEqual([
      '',
      'new',
      'contracts',
      'audiences',
      'attribution',
    ]);
    expect(tabs('business.billing_only')).toEqual(['invoices']);
    expect(
      nav.visibleOrganizationNodes(at('business.analyst')).map((node) => node.segment),
    ).not.toContain('ads');
  });

  it('reads exactly one owner, and builds each owner’s console and API paths', () => {
    expect(owners.adsOwnerOf(form({ organizationId: ORG }))).toEqual({
      type: 'organization',
      id: ORG,
    });
    expect(owners.adsOwnerOf(form({ organizationId: ORG, businessId: BUSINESS }))).toBe(undefined);
    expect(owners.adsOwnerOf(form({}))).toBe(undefined);
    const org = owners.organizationAds(ORG);
    expect(owners.adsApiBase(org)).toBe(`/organizations/${ORG}/ads`);
    expect(owners.adsCampaignConsolePath(org, CAMPAIGN)).toBe(`/o/${ORG}/ads/${CAMPAIGN}`);
    expect(owners.adsInvoicesPath(org)).toBe(`/o/${ORG}/ads/invoices`);
    expect(owners.adsInvoicesPath(owners.businessAds(BUSINESS))).toBe(`/b/${BUSINESS}/ads/billing`);
  });
});

/* -------------------------------------------------------------- contracts */

describe('contracts and the products they sell', () => {
  it('offers Accept exactly where the transition table lets the billing member', () => {
    for (const status of AD_CONTRACT_STATUSES) {
      expect(view.contractAcceptable({ status }), status).toBe(
        canTransitionContract(status, 'active', 'billing_member'),
      );
    }
    expect(AD_CONTRACT_STATUSES.filter((status) => view.contractAcceptable({ status }))).toEqual([
      'offered',
    ]);
  });

  it('lists what needs an answer first, and finds the active contract', () => {
    const rows = [
      { status: 'ended' as const, startsOn: '2026-01-01' },
      { status: 'active' as const, startsOn: '2026-09-01' },
      { status: 'offered' as const, startsOn: '2026-11-01' },
    ];
    expect(view.contractsInOrder(rows).map((row) => row.status)).toEqual([
      'offered',
      'active',
      'ended',
    ]);
    expect(view.activeContractOf(rows)?.startsOn).toBe('2026-09-01');
  });

  it('offers only the campaign products a contract sells, and each one’s subjects', () => {
    const line = (product: string) => ({ product }) as never;
    expect(
      view.campaignProductsOf({ lines: [line('enhanced_profile'), line('spotlight')] }),
    ).toEqual(['spotlight']);
    expect(view.campaignProductsOf(undefined)).toEqual([]);
    for (const product of ENTERPRISE_CAMPAIGN_PRODUCTS) {
      expect(view.subjectTypesOf(product)).toEqual(ENTERPRISE_AD_PRODUCT_RULES[product].subjects);
    }
  });
});

/* -------------------------------------------------------------- the form */

describe('the campaign form reader', () => {
  const base = {
    name: ' Soho brand ',
    product: 'showcase',
    objective: 'awareness',
    headline: 'Fresh every morning',
    body: '',
    cta: 'learn_more',
    audienceId: '',
  };

  it('promotes the brand as the organization itself, never a box', () => {
    const parsed = view.parseEnterpriseCampaignForm(
      form({ ...base, subjectType: 'organization', subjectBusinessId: SHOP }),
      ORG,
    );
    expect(parsed).toMatchObject({
      ok: true,
      data: {
        name: 'Soho brand',
        subject: { type: 'organization', id: ORG },
        audienceId: null,
        creative: { headline: 'Fresh every morning', body: null, cta: 'learn_more' },
      },
    });
  });

  it('reads one location, one product and an audience from their own boxes', () => {
    expect(
      view.parseEnterpriseCampaignForm(
        form({ ...base, subjectType: 'business', subjectBusinessId: SHOP, audienceId: AUDIENCE }),
        ORG,
      ),
    ).toMatchObject({
      ok: true,
      data: { subject: { type: 'business', id: SHOP }, audienceId: AUDIENCE },
    });
    expect(
      view.parseEnterpriseCampaignForm(
        form({ ...base, product: 'spotlight', subjectType: 'product', subjectProductId: SHOP }),
        ORG,
      ),
    ).toMatchObject({ ok: true, data: { subject: { type: 'product', id: SHOP } } });
  });

  it('refuses a subject the product cannot promote, on the subject box', () => {
    const parsed = view.parseEnterpriseCampaignForm(
      form({ ...base, product: 'spotlight', subjectType: 'business', subjectBusinessId: SHOP }),
      ORG,
    );
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(
        parsed.error.issues.map((issue) => view.campaignControlOf(issue.path.join('.'))),
      ).toContain('subjectType');
    }
    expect(view.campaignControlOf('creative.headline')).toBe('headline');
    expect(view.campaignControlOf('audienceId')).toBe('audienceId');
  });
});

/* ------------------------------------------------------- moves and payment */

describe('the listing’s moves and payment, over an organization owner', () => {
  it('moves an organization’s campaign at the organization, landing on its page', async () => {
    apiFetch.mockResolvedValueOnce(CAMPAIGN_ROW);
    await expect(
      ads.moveCampaign(
        undefined,
        form({ organizationId: ORG, campaignId: CAMPAIGN, action: 'submit', from: 'campaign' }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/ads/${CAMPAIGN}?done=submitted`);
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, 'permission.marketing.manage');
    expect(requireMembership).not.toHaveBeenCalled();
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/ads/campaigns/${CAMPAIGN}/submit`,
      }),
    );
  });

  it('words an organization’s submit refusal by step, and leaves a listing’s alone', async () => {
    apiFetch.mockRejectedValueOnce(denial('plan'));
    const org = await ads.moveCampaign(
      undefined,
      form({ organizationId: ORG, campaignId: CAMPAIGN, action: 'resume', from: 'campaign' }),
    );
    expect(org).toMatchObject({ ok: false, code: 'plan' });
    expect(org.ok === false && org.message).toMatch(/plan that grants it/u);
    apiFetch.mockRejectedValueOnce(denial('flag'));
    const listing = await ads.moveCampaign(
      undefined,
      form({ businessId: BUSINESS, campaignId: CAMPAIGN, action: 'resume', from: 'campaign' }),
    );
    expect(listing).toMatchObject({ ok: false, code: 'flag', message: 'Denied.' });
    expect(requireMembership).toHaveBeenCalledWith(BUSINESS, 'permission.marketing.manage');
  });

  it('pays an organization’s failed invoice under billing at the organization', async () => {
    apiFetch.mockResolvedValueOnce({
      transactionId: INVOICE,
      status: 'requires_action',
      clientSecret: 'pi_secret',
    });
    const result = await ads.payAdInvoice(
      undefined,
      form({ organizationId: ORG, invoiceId: INVOICE, idempotencyKey: KEY }),
    );
    expect(result).toMatchObject({ ok: true, data: { clientSecret: 'pi_secret' } });
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, 'permission.billing.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/organizations/${ORG}/ads/invoices/${INVOICE}/pay`,
        idempotencyKey: KEY,
      }),
    );

    apiFetch.mockResolvedValueOnce({
      transactionId: INVOICE,
      status: 'succeeded',
      clientSecret: null,
    });
    await expect(
      ads.payAdInvoice(
        undefined,
        form({ organizationId: ORG, invoiceId: INVOICE, idempotencyKey: KEY }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/ads/invoices?done=paid`);
  });

  it('reaches nobody from a form naming both owners or neither', async () => {
    const named: Record<string, string>[] = [{ organizationId: ORG, businessId: BUSINESS }, {}];
    for (const owner of named) {
      const result = await ads.moveCampaign(
        undefined,
        form({ ...owner, campaignId: CAMPAIGN, action: 'pause', from: 'campaign' }),
      );
      expect(result).toMatchObject({ ok: false, code: 'not_found' });
    }
    expect(requireMembership).not.toHaveBeenCalled();
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

/* ----------------------------------------------- the organization's own */

describe('accepting a contract', () => {
  it('posts the accept under billing at the organization, landing on the contracts', async () => {
    apiFetch.mockResolvedValueOnce({
      id: CONTRACT,
      organizationId: ORG,
      status: 'active',
      billingStatus: 'active',
      currency: 'GBP',
      timezone: 'Europe/London',
      invoicePeriod: 'monthly',
      netDays: 30,
      startsOn: '2026-10-01',
      endsOn: null,
      note: null,
      billingUserId: AUDIENCE,
      acceptedAt: '2026-10-01T10:00:00.000Z',
      endedAt: null,
      endNote: null,
      lines: [],
      createdAt: '2026-10-01T09:00:00.000Z',
      updatedAt: '2026-10-01T10:00:00.000Z',
    });
    await expect(
      orgAds.acceptAdContractAction(undefined, form({ organizationId: ORG, contractId: CONTRACT })),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/ads/contracts?done=accepted`);
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, 'permission.billing.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/ads/contracts/${CONTRACT}/accept`,
      }),
    );
  });

  it('keeps the service’s no_billing, words the flag, and refuses a bad id without calling', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(402, {
        code: 'payment_required',
        message: 'Save a card first.',
        fieldErrors: [],
        details: { reason: 'no_billing' },
      }),
    );
    expect(
      await orgAds.acceptAdContractAction(
        undefined,
        form({ organizationId: ORG, contractId: CONTRACT }),
      ),
    ).toMatchObject({ ok: false, code: 'no_billing', message: 'Save a card first.' });
    apiFetch.mockRejectedValueOnce(denial('flag'));
    expect(
      await orgAds.acceptAdContractAction(
        undefined,
        form({ organizationId: ORG, contractId: CONTRACT }),
      ),
    ).toMatchObject({
      ok: false,
      code: 'flag',
      message: 'Enterprise advertising is not available yet.',
    });
    apiFetch.mockClear();
    expect(
      await orgAds.acceptAdContractAction(
        undefined,
        form({ organizationId: ORG, contractId: 'x' }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('saving a campaign', () => {
  const fields = {
    organizationId: ORG,
    name: 'Soho brand',
    product: 'showcase',
    objective: 'awareness',
    subjectType: 'organization',
    headline: 'Fresh every morning',
    cta: 'learn_more',
  };

  it('drafts with POST and edits with PUT, the whole write, then opens the campaign', async () => {
    apiFetch.mockResolvedValueOnce(CAMPAIGN_ROW);
    await expect(orgAds.saveEnterpriseCampaignAction(undefined, form(fields))).rejects.toThrow(
      `NEXT_REDIRECT /o/${ORG}/ads/${CAMPAIGN}?done=saved`,
    );
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/ads/campaigns`,
        body: expect.objectContaining({
          subject: { type: 'organization', id: ORG },
          audienceId: null,
        }),
      }),
    );
    apiFetch.mockResolvedValueOnce(CAMPAIGN_ROW);
    await expect(
      orgAds.saveEnterpriseCampaignAction(undefined, form({ ...fields, campaignId: CAMPAIGN })),
    ).rejects.toThrow('NEXT_REDIRECT');
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({
        method: 'PUT',
        path: `/organizations/${ORG}/ads/campaigns/${CAMPAIGN}`,
      }),
    );
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, 'permission.marketing.manage');
  });

  it('sends nothing for a write the schema refuses, or a campaign id that is not one', async () => {
    expect(
      await orgAds.saveEnterpriseCampaignAction(undefined, form({ ...fields, headline: '' })),
    ).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(
      await orgAds.saveEnterpriseCampaignAction(undefined, form({ ...fields, campaignId: 'nope' })),
    ).toMatchObject({ ok: false, code: 'not_found' });
    expect(requireOrganizationPermission).not.toHaveBeenCalled();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('words its refusal by step', async () => {
    apiFetch.mockRejectedValueOnce(denial('plan'));
    const result = await orgAds.saveEnterpriseCampaignAction(undefined, form(fields));
    expect(result).toMatchObject({ ok: false, code: 'plan' });
  });
});

/* ------------------------------------------------------------------ copy */

describe('the copy', () => {
  it('parses the campaign fixture with the wire schema', () => {
    expect(AdCampaignSchema.safeParse(CAMPAIGN_ROW).success).toBe(true);
  });

  it('names every product, status, pricing, period and step in both languages', () => {
    for (const locale of ['en', 'es']) {
      const copy = messages(locale);
      const keys = [
        ...ENTERPRISE_AD_PRODUCTS.map((product) => `organizations.ads.form.products.${product}`),
        ...AD_CONTRACT_STATUSES.map((status) => `organizations.ads.contracts.statuses.${status}`),
        ...ENTERPRISE_PRICING_MODELS.map(
          (pricing) => `organizations.ads.contracts.pricings.${pricing}`,
        ),
        ...AD_INVOICE_PERIODS.map((period) => `organizations.ads.contracts.periods.${period}`),
        ...['flag', 'plan', 'closed'].map((step) => `organizations.ads.steps.${step}`),
        ...AD_CAMPAIGN_STATUSES.map((status) => `ads.statuses.${status}`),
        'ads.done.accepted',
      ];
      for (const key of keys) expect(dig(copy, key), `${locale} ${key}`).toBeTypeOf('string');
    }
  });
});
