/**
 * An organization's offline attribution at its seams (P101k · TASK-101k,
 * `ADS-3` over P101d).
 *
 * - The Attribution tab names the key every attribution route asks, read from
 *   the controller: creating a key or a number also carries
 *   `@Requires('enterprise.ads')`; revoking and releasing never do.
 * - Creating a key returns its secret for the one render that shows it, and
 *   refreshes the list; every other write redirects with a closed-list outcome.
 * - A 503 (no telephony provider) is worded by its status, because the
 *   envelope carries no reason for one (q680); `@Requires` by its step.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const revalidatePath = vi.fn();
const refresh = vi.fn();
const requireOrganizationPermission = vi.fn();

const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({
  revalidatePath: (path: string) => revalidatePath(path),
  refresh: () => refresh(),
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
vi.mock('@/lib/server/memberships', () => ({ requireMembership: vi.fn() }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'token' }));
vi.mock('@/lib/server/groups', () => ({ requireGroupPermission: vi.fn() }));
vi.mock('@/lib/server/networks', () => ({ requireNetworkPermission: vi.fn() }));
vi.mock('@/lib/server/organizations', () => ({
  requireOrganizationPermission: (...args: unknown[]) => requireOrganizationPermission(...args),
}));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const actions = await import('@/actions/organization-ads.actions');
const view = await import('@/lib/organization-ads');
const { ADS_OUTCOMES } = await import('@/lib/ads-view');

const ORG = '11111111-2222-4333-8444-555555555555';
const SHOP = '44444444-2222-4333-8444-666666666666';
const CAMPAIGN = '55555555-5555-4555-8555-555555555555';
const KEY = '66666666-6666-4666-8666-666666666666';
const NUMBER = '77777777-7777-4777-8777-777777777777';
const AT = '2026-10-01T10:00:00.000Z';

const KEY_ROW = {
  id: KEY,
  organizationId: ORG,
  hint: 'acsec_ab',
  createdAt: AT,
  lastUsedAt: null,
  revokedAt: null,
};
const NUMBER_ROW = {
  id: NUMBER,
  organizationId: ORG,
  campaignId: CAMPAIGN,
  businessId: SHOP,
  number: '+442071838750',
  provider: 'telnyx',
  createdAt: AT,
  releasedAt: null,
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  data.set('csrf', 'c');
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

function error(status: number, reason?: string): InstanceType<typeof ApiError> {
  return new ApiError(status, {
    code: status === 503 ? 'service_unavailable' : 'forbidden',
    message: status === 503 ? 'An unexpected error occurred.' : 'Denied.',
    fieldErrors: [],
    ...(reason === undefined ? {} : { details: { reason } }),
  });
}

const messages = (locale: string): { ads: { done: Record<string, string> } } =>
  JSON.parse(
    readFileSync(resolve(import.meta.dirname, `../../messages/${locale}.json`), 'utf8'),
  ) as {
    ads: { done: Record<string, string> };
  };

beforeEach(() => {
  apiFetch.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  refresh.mockClear();
  requireOrganizationPermission.mockReset();
  requireOrganizationPermission.mockResolvedValue({ ok: true, token: 'token', organization: {} });
});

describe('the Attribution tab', () => {
  it('names marketing, the key every attribution route asks; only creating carries @Requires', () => {
    expect(view.ORGANIZATION_ADS_TABS.find((tab) => tab.segment === 'attribution')?.anyOf).toEqual([
      'permission.marketing.manage',
    ]);
    const controller = readFileSync(
      resolve(
        import.meta.dirname,
        '../../../api/src/modules/ads/attribution/organization-attribution.controller.ts',
      ),
      'utf8',
    );
    expect(controller).toContain("const MARKETING = 'permission.marketing.manage'");
    const routes = [
      ...controller.matchAll(
        /@(Get|Post)\('([^']+)'\)\s*(?:@HttpCode\([^)]*\)\s*)?@RequiresPermission\(MARKETING, AT_ORGANIZATION\)\s*(@Requires\('enterprise\.ads'\))?/gu,
      ),
    ].map(
      (match) => `${match[1] ?? ''} ${match[2] ?? ''}${match[3] === undefined ? '' : ' gated'}`,
    );
    expect(routes).toEqual([
      'Get conversion-keys',
      'Post conversion-keys gated',
      'Post conversion-keys/:keyId/revoke',
      'Get campaigns/:campaignId/tracking-numbers',
      'Post campaigns/:campaignId/tracking-numbers gated',
      'Post tracking-numbers/:numberId/release',
      'Get campaigns/:campaignId/attribution',
    ]);
  });

  it('words every outcome its writes land on, in both languages', () => {
    for (const outcome of ['key_revoked', 'number_added', 'number_released'] as const) {
      expect(ADS_OUTCOMES).toContain(outcome);
      for (const locale of ['en', 'es']) {
        expect(messages(locale).ads.done[outcome], `${locale} ${outcome}`).toBeTypeOf('string');
      }
    }
  });
});

describe('conversion keys', () => {
  it('creates one under marketing at the organization, returning its secret once', async () => {
    apiFetch.mockResolvedValueOnce({ key: KEY_ROW, secret: 'acsec_shown_once' });
    const result = await actions.createConversionKeyAction(
      undefined,
      form({ organizationId: ORG }),
    );
    expect(result).toEqual({ ok: true, data: { keyId: KEY, secret: 'acsec_shown_once' } });
    expect(requireOrganizationPermission).toHaveBeenCalledWith(ORG, 'permission.marketing.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/ads/conversion-keys`,
      }),
    );
    expect(refresh).toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('words the plan refusal by step and keeps the service’s switched-off answer', async () => {
    apiFetch.mockRejectedValueOnce(error(403, 'plan'));
    const plan = await actions.createConversionKeyAction(undefined, form({ organizationId: ORG }));
    expect(plan).toMatchObject({ ok: false, code: 'plan' });
    apiFetch.mockRejectedValueOnce(
      new ApiError(404, {
        code: 'not_found',
        message: 'The Conversion API is not available.',
        fieldErrors: [],
        details: { reason: 'attribution_unavailable' },
      }),
    );
    expect(
      await actions.createConversionKeyAction(undefined, form({ organizationId: ORG })),
    ).toMatchObject({
      ok: false,
      code: 'attribution_unavailable',
      message: 'The Conversion API is not available.',
    });
  });

  it('revokes on its route and lands back on the keys', async () => {
    await expect(
      actions.revokeConversionKeyAction(undefined, form({ organizationId: ORG, keyId: KEY })),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/ads/attribution?done=key_revoked`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ path: `/organizations/${ORG}/ads/conversion-keys/${KEY}/revoke` }),
    );
  });
});

describe('tracking numbers', () => {
  it('buys one for the location chosen, landing on the campaign', async () => {
    apiFetch.mockResolvedValueOnce(NUMBER_ROW);
    await expect(
      actions.provisionTrackingNumberAction(
        undefined,
        form({ organizationId: ORG, campaignId: CAMPAIGN, businessId: SHOP }),
      ),
    ).rejects.toThrow(`NEXT_REDIRECT /o/${ORG}/ads/${CAMPAIGN}?done=number_added`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/organizations/${ORG}/ads/campaigns/${CAMPAIGN}/tracking-numbers`,
        body: { businessId: SHOP },
      }),
    );
  });

  it('asks for a location before anything, and words a missing provider by its status', async () => {
    expect(
      await actions.provisionTrackingNumberAction(
        undefined,
        form({ organizationId: ORG, campaignId: CAMPAIGN }),
      ),
    ).toMatchObject({ ok: false, fieldErrors: [expect.objectContaining({ path: 'businessId' })] });
    expect(apiFetch).not.toHaveBeenCalled();
    apiFetch.mockRejectedValueOnce(error(503));
    const unconfigured = await actions.provisionTrackingNumberAction(
      undefined,
      form({ organizationId: ORG, campaignId: CAMPAIGN, businessId: SHOP }),
    );
    expect(unconfigured).toMatchObject({ ok: false, code: 'unconfigured' });
    expect(unconfigured.ok === false && unconfigured.message).toMatch(/nothing was charged/u);
  });

  it('releases on its route, and reaches nothing without the permission', async () => {
    apiFetch.mockResolvedValueOnce({ ...NUMBER_ROW, releasedAt: AT });
    await expect(
      actions.releaseTrackingNumberAction(
        undefined,
        form({ organizationId: ORG, campaignId: CAMPAIGN, numberId: NUMBER }),
      ),
    ).rejects.toThrow(`?done=number_released`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/organizations/${ORG}/ads/tracking-numbers/${NUMBER}/release`,
      }),
    );
    apiFetch.mockClear();
    requireOrganizationPermission.mockResolvedValueOnce({ ok: false, reason: 'forbidden' });
    expect(
      await actions.releaseTrackingNumberAction(
        undefined,
        form({ organizationId: ORG, campaignId: CAMPAIGN, numberId: NUMBER }),
      ),
    ).toMatchObject({ ok: false, code: 'forbidden' });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
