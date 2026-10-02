/**
 * §40 Advertising ▸ Enterprise Ads, ▸ Audiences, ▸ Attribution at their seams
 * (P101j · TASK-101j, `ADS-3`).
 *
 * - The decisions are the contracts' transition tables, read for an
 *   administrator: a contract is changed only while offered and ended while
 *   offered or active; a variant is approved or rejected in review and retired
 *   once approved.
 * - Amounts are read in the contract's own currency exponent and written back
 *   the same way; a term is whole months.
 * - An audience rule is shown by kind and bounds, never by the ids it picks.
 * - The writes ask `permission.ad.manage`, send exactly the body the API takes
 *   or nothing, and refuse a page that has moved on.
 * - Every switch the consoles explain is catalogued, and the three nodes name
 *   the read key every route behind them asks.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  AD_AUDIENCE_RULE_KINDS,
  AD_CONTRACT_STATUSES,
  AD_CREATIVE_VARIANT_STATUSES,
  FEATURE_KEYS,
  FLAG_KEYS,
  canTransitionContract,
  canTransitionVariant,
  type AdAudienceRule,
} from '@jeiger/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authorise = vi.fn();
const revalidatePath = vi.fn();
const redirect = vi.fn((to: string) => {
  throw new Error(`NEXT_REDIRECT ${to}`);
});
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ redirect: (to: string) => redirect(to) }));
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authorise: (...args: unknown[]) => authorise(...args) }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const consoles = await import('@/lib/enterprise-ads-consoles');
const { navNodeAt } = await import('@/lib/nav');
const { AD_CONSOLES } = await import('@/lib/ad-consoles');
const actions = await import('@/actions/enterprise-ads.actions');

const ORG = 'eeeeeeee-0000-4000-8000-000000000101';
const SHOP = 'eeeeeeee-0000-4000-8000-000000000202';
const CONTRACT = 'eeeeeeee-0000-4000-8000-000000000303';
const VARIANT = 'eeeeeeee-0000-4000-8000-000000000404';

const CONTRACT_ROW = {
  id: CONTRACT,
  organizationId: ORG,
  status: 'offered',
  billingStatus: 'active',
  currency: 'GBP',
  timezone: 'Europe/London',
  invoicePeriod: 'monthly',
  netDays: 30,
  startsOn: '2026-11-01',
  endsOn: null,
  note: null,
  billingUserId: null,
  acceptedAt: null,
  endedAt: null,
  endNote: null,
  lines: [],
  createdAt: '2026-10-01T10:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z',
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const api = (path: string): string =>
  readFileSync(resolve(import.meta.dirname, '../../../api/src/modules/ads', path), 'utf8');

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockResolvedValue({});
  authorise.mockReset();
  authorise.mockResolvedValue({ ok: true, auth: { token: 'token' } });
  redirect.mockClear();
});

describe('the nodes and their routes', () => {
  it('name the read key every route behind them asks', () => {
    for (const path of [
      consoles.ENTERPRISE_ADS_PATH,
      consoles.AUDIENCES_PATH,
      consoles.ATTRIBUTION_PATH,
    ]) {
      const node = navNodeAt(path);
      expect(node?.built, path).toBe(true);
      expect(node?.permission, path).toBe(consoles.AD_READ);
    }
    for (const file of [
      'enterprise/admin-ad-contracts.controller.ts',
      'audiences/admin-ad-audiences.controller.ts',
      'attribution/admin-attribution.controller.ts',
    ]) {
      const source = api(file);
      expect(source, file).toMatch(/const READ = 'permission\.ad\.read'/u);
      const writes = [...source.matchAll(/@(Post|Put)\(/gu)].length;
      const manages = [...source.matchAll(/@RequiresPermission\(MANAGE\)/gu)].length;
      expect(manages, file).toBe(writes);
    }
  });

  it('explain only catalogued switches, and home each config row once', () => {
    for (const entry of consoles.ENTERPRISE_ADS_FLAGS) {
      expect(FLAG_KEYS.map((flag) => flag.key)).toContain(entry.key);
    }
    for (const entry of consoles.ENTERPRISE_ADS_FEATURES) expect(FEATURE_KEYS).toContain(entry.key);
    expect(AD_CONSOLES.audiences.keys).toEqual(['ads.audiences']);
    expect(AD_CONSOLES.attribution.keys).toEqual(['ads.offline_attribution']);
  });
});

describe('contracts', () => {
  it('changes an offer only, and ends exactly what the table lets an administrator', () => {
    for (const status of AD_CONTRACT_STATUSES) {
      expect(consoles.contractEditable(status), status).toBe(status === 'offered');
      expect(consoles.contractEndable(status), status).toBe(
        canTransitionContract(status, 'ended', 'admin'),
      );
      expect(consoles.CONTRACT_STATUS_MEANING[status].length).toBeGreaterThan(0);
    }
  });

  it('offers on a line only what can serve, priced only the ways it is sold', () => {
    expect(consoles.OFFERABLE_PRODUCTS).toEqual(['enhanced_profile', 'showcase', 'spotlight']);
    expect(consoles.pricingsOf('enhanced_profile')).toEqual(['flat_monthly']);
    expect(consoles.pricingMetered('cpc')).toBe(true);
    expect(consoles.pricingMetered('flat_monthly')).toBe(false);
  });

  it('reads an amount in the currency’s exponent and writes it back the same', () => {
    expect(consoles.minorUnitsOf('0.45', 'GBP')).toBe(45);
    expect(consoles.minorUnitsOf('250', 'GBP')).toBe(25_000);
    expect(consoles.minorUnitsOf('1.5', 'JPY')).toBeNull();
    expect(consoles.minorUnitsOf('1500', 'JPY')).toBe(1500);
    expect(consoles.minorUnitsOf('1.234', 'KWD')).toBe(1234);
    expect(consoles.minorUnitsOf('1,250', 'GBP')).toBeNull();
    for (const [minor, currency] of [
      [45, 'GBP'],
      [1500, 'JPY'],
      [1234, 'KWD'],
      [1_000_000_00, 'USD'],
    ] as const) {
      expect(consoles.minorUnitsOf(consoles.amountText(minor, currency), currency)).toBe(minor);
    }
  });

  it('turns month boxes into a whole-month term', () => {
    expect(consoles.monthStart('2026-11')).toBe('2026-11-01');
    expect(consoles.monthEnd('2027-02')).toBe('2027-02-28');
    expect(consoles.monthEnd('2028-02')).toBe('2028-02-29');
    expect(consoles.monthStart('2026-13')).toBeNull();
    expect(consoles.monthOf('2026-11-01')).toBe('2026-11');
  });
});

describe('creatives and audiences', () => {
  it('offers exactly the decisions the variant table lets an administrator', () => {
    for (const status of AD_CREATIVE_VARIANT_STATUSES) {
      expect(consoles.creativeDecisionsFrom(status), status).toEqual(
        (['approve', 'reject', 'retire'] as const).filter((decision) =>
          canTransitionVariant(status, consoles.CREATIVE_DECISION_TARGET[decision], 'admin'),
        ),
      );
    }
    expect(consoles.creativeDecisionsFrom('in_review')).toEqual(['approve', 'reject']);
    expect(consoles.creativeDecisionsFrom('approved')).toEqual(['retire']);
    expect([...consoles.CREATIVE_QUEUES].toSorted()).toEqual(
      [...AD_CREATIVE_VARIANT_STATUSES].toSorted(),
    );
  });

  it('shows a rule by kind and bounds, never the ids it picks', () => {
    const rules: AdAudienceRule[] = [
      { kind: 'retargeting', event: 'clicked', withinDays: 7 },
      { kind: 'followers', locationIds: [SHOP] },
      { kind: 'reviewers', withinDays: 30, locationIds: [] },
      { kind: 'diners', withinDays: 90, locationIds: [SHOP, ORG] },
      { kind: 'service_customers', withinDays: 60, locationIds: [] },
    ];
    expect(rules.map((rule) => rule.kind).toSorted()).toEqual(
      [...AD_AUDIENCE_RULE_KINDS].toSorted(),
    );
    for (const rule of rules) {
      const summary = consoles.audienceRuleSummary(rule);
      expect(summary).not.toContain(SHOP);
      expect(summary).not.toContain(ORG);
    }
    expect(consoles.audienceRuleSummary(rules[3] as AdAudienceRule)).toContain('2 named locations');
  });

  it('reads a report range of campaign days, else the last fourteen', () => {
    expect(consoles.attributionRangeOf('2026-09-01', '2026-09-30', new Date(), 'UTC')).toEqual({
      from: '2026-09-01',
      to: '2026-09-30',
    });
    const fallback = consoles.attributionRangeOf(
      '2026-09-30',
      '2026-09-01',
      new Date('2026-10-01T23:30:00Z'),
      'Asia/Tokyo',
    );
    expect(fallback).toEqual({ from: '2026-09-19', to: '2026-10-02' });
  });
});

describe('saveContractAction', () => {
  const fields = {
    organizationId: ORG,
    currency: 'gbp',
    timezone: 'Europe/London',
    invoicePeriod: 'monthly',
    netDays: '30',
    startsOn: '2026-11',
    endsOn: '2027-04',
    note: '',
    lines: JSON.stringify([
      { product: 'showcase', pricing: 'cpc', price: '0.45', cap: '50.00', locationIds: [SHOP] },
      { product: 'spotlight', pricing: 'flat_monthly', price: '250', cap: '9', locationIds: [] },
    ]),
  };

  it('offers with exactly the body the API takes, amounts in minor units, under ad.manage', async () => {
    apiFetch.mockResolvedValueOnce(CONTRACT_ROW);
    await expect(actions.saveContractAction(undefined, form(fields))).rejects.toThrow(
      `NEXT_REDIRECT /advertising/enterprise-ads/${CONTRACT}?done=offered`,
    );
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.ad.manage');
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/admin/ads/contracts',
        body: {
          organizationId: ORG,
          currency: 'GBP',
          timezone: 'Europe/London',
          invoicePeriod: 'monthly',
          netDays: 30,
          startsOn: '2026-11-01',
          endsOn: '2027-04-30',
          note: null,
          lines: [
            {
              product: 'showcase',
              pricing: 'cpc',
              priceMinor: 45,
              dailyCapMinor: 5000,
              locationIds: [SHOP],
            },
            // A flat line drops whatever its cap box held.
            {
              product: 'spotlight',
              pricing: 'flat_monthly',
              priceMinor: 25_000,
              dailyCapMinor: null,
              locationIds: [],
            },
          ],
        },
      }),
    );
  });

  it('changes an offer with PUT, and refuses one the page shows as already accepted', async () => {
    apiFetch.mockResolvedValueOnce(CONTRACT_ROW);
    await expect(
      actions.saveContractAction(
        undefined,
        form({ ...fields, contractId: CONTRACT, from: 'offered' }),
      ),
    ).rejects.toThrow(`?done=saved`);
    expect(apiFetch).toHaveBeenLastCalledWith(
      expect.objectContaining({ method: 'PUT', path: `/admin/ads/contracts/${CONTRACT}` }),
    );
    apiFetch.mockClear();
    expect(
      await actions.saveContractAction(
        undefined,
        form({ ...fields, contractId: CONTRACT, from: 'active' }),
      ),
    ).toMatchObject({ ok: false });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('refuses an amount it cannot read, on its row, and a shape the schema refuses, sending nothing', async () => {
    const bad = await actions.saveContractAction(
      undefined,
      form({
        ...fields,
        lines: JSON.stringify([
          { product: 'showcase', pricing: 'cpc', price: '1,250', cap: '', locationIds: [] },
        ]),
      }),
    );
    expect(bad).toMatchObject({
      ok: false,
      fieldErrors: [expect.objectContaining({ path: 'lines.0.priceMinor' })],
    });
    const capless = await actions.saveContractAction(
      undefined,
      form({
        ...fields,
        lines: JSON.stringify([
          { product: 'showcase', pricing: 'cpc', price: '1', cap: '', locationIds: [] },
        ]),
      }),
    );
    expect(capless).toMatchObject({ ok: false, code: 'validation_failed' });
    expect(capless.ok === false && capless.fieldErrors.map((error) => error.message)).toContain(
      'cap_required',
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('refuses without the permission, calling nothing', async () => {
    authorise.mockResolvedValueOnce({
      ok: false,
      message: 'No.',
      fieldErrors: [],
      code: 'forbidden',
    });
    expect(await actions.saveContractAction(undefined, form(fields))).toMatchObject({ ok: false });
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('ending and deciding', () => {
  it('ends with a note, and never without one or from an ended contract', async () => {
    await expect(
      actions.endContractAction(
        undefined,
        form({ contractId: CONTRACT, from: 'active', note: 'Rebrand' }),
      ),
    ).rejects.toThrow(`/advertising/enterprise-ads/${CONTRACT}?done=ended`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/ads/contracts/${CONTRACT}/end`,
        body: { note: 'Rebrand' },
      }),
    );
    apiFetch.mockClear();
    expect(
      await actions.endContractAction(
        undefined,
        form({ contractId: CONTRACT, from: 'active', note: '' }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      await actions.endContractAction(
        undefined,
        form({ contractId: CONTRACT, from: 'ended', note: 'x' }),
      ),
    ).toMatchObject({ ok: false });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('decides a variant in review, needs a note to reject, and refuses a moved-on page', async () => {
    await expect(
      actions.decideCreativeAction(
        undefined,
        form({ variantId: VARIANT, from: 'in_review', decision: 'approve' }),
      ),
    ).rejects.toThrow(`/advertising/audiences/creatives/${VARIANT}?done=decided`);
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: `/admin/ads/creatives/${VARIANT}/decision`,
        body: { decision: 'approve', note: null },
      }),
    );
    apiFetch.mockClear();
    expect(
      await actions.decideCreativeAction(
        undefined,
        form({ variantId: VARIANT, from: 'in_review', decision: 'reject' }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      await actions.decideCreativeAction(
        undefined,
        form({ variantId: VARIANT, from: 'approved', decision: 'approve' }),
      ),
    ).toMatchObject({ ok: false });
    expect(apiFetch).not.toHaveBeenCalled();
    expect(authorise).toHaveBeenCalledWith(expect.any(FormData), 'permission.ad.manage');
  });
});
