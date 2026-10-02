/**
 * Enterprise advertising's rules (P101c · `ADS-3`; ADR-143): the product
 * catalogue and its placeholders, what a contract line may say, whole-month
 * terms, the invoicing terms' arithmetic, and which location a brand is drawn
 * as.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AD_CONTRACT_TRANSITIONS,
  AD_ENTERPRISE_CAMPAIGN_PRODUCTS,
  AdContractWriteSchema,
  ENTERPRISE_AD_PRODUCTS,
  ENTERPRISE_AD_PRODUCT_RULES,
  ENTERPRISE_CAMPAIGN_PRODUCTS,
  EnterpriseCampaignWriteSchema,
  SELLABLE_ENTERPRISE_PRODUCTS,
  brandLocationFor,
  canTransitionContract,
  completedContractMonths,
  contractBillableBefore,
  contractInForce,
  contractLineCovers,
  contractLineProblems,
  contractToday,
  enterpriseAdProductCatalogue,
  enterpriseProductServes,
  fundingOf,
  invoiceDueAt,
  placementAccepts,
} from '../src/index.js';

const ORG = '10101010-0000-4000-8000-000000000001';
const LOC_A = '10101010-0000-4000-8000-0000000000a1';
const LOC_B = '10101010-0000-4000-8000-0000000000b1';

/** Every location ranks alike: the first candidate wins. */
const first = () => 1;

const offer = (over: Record<string, unknown> = {}) => ({
  organizationId: ORG,
  currency: 'GBP',
  timezone: 'Europe/London',
  invoicePeriod: 'monthly',
  netDays: 30,
  startsOn: '2026-10-01',
  endsOn: '2027-03-31',
  lines: [{ product: 'showcase', pricing: 'cpm', priceMinor: 900, dailyCapMinor: 5000 }],
  ...over,
});

describe('the enterprise product catalogue', () => {
  it('names every product feature map §26 row 4 lists, and serves only three of them', () => {
    expect(ENTERPRISE_AD_PRODUCTS).toEqual([
      'enhanced_profile',
      'showcase',
      'spotlight',
      'display',
      'video',
      'ctv',
      'audio',
    ]);
    expect(SELLABLE_ENTERPRISE_PRODUCTS).toEqual(['enhanced_profile', 'showcase', 'spotlight']);
  });

  it('a placeholder serves nothing, occupies no placement and has no price to sell at', () => {
    for (const product of ['display', 'video', 'ctv', 'audio'] as const) {
      expect(enterpriseProductServes(product)).toBe(false);
      expect(ENTERPRISE_AD_PRODUCT_RULES[product]).toEqual({
        serving: 'none',
        placement: null,
        subjects: [],
        pricing: [],
      });
    }
  });

  it('every serving product sits on a placement that can draw what it promotes', () => {
    for (const product of SELLABLE_ENTERPRISE_PRODUCTS) {
      const rule = ENTERPRISE_AD_PRODUCT_RULES[product];
      expect(rule.placement).not.toBeNull();
      expect(rule.pricing.length).toBeGreaterThan(0);
      for (const subject of rule.subjects) {
        expect(placementAccepts(rule.placement ?? 'search', subject)).toBe(true);
      }
    }
  });

  it('the campaign products are exactly the unit products, declared once in ads.ts', () => {
    expect([...ENTERPRISE_CAMPAIGN_PRODUCTS]).toEqual([...AD_ENTERPRISE_CAMPAIGN_PRODUCTS]);
    expect(
      ENTERPRISE_AD_PRODUCTS.filter(
        (product) => ENTERPRISE_AD_PRODUCT_RULES[product].serving === 'unit',
      ),
    ).toEqual([...AD_ENTERPRISE_CAMPAIGN_PRODUCTS]);
  });

  it('an enterprise campaign is billed after the fact, like the auction', () => {
    expect(fundingOf('enterprise')).toBe('postpaid');
    expect(fundingOf('auction')).toBe('postpaid');
    expect(fundingOf('event_boost')).toBe('prepaid');
  });

  it('the console catalogue lists every product with its rule', () => {
    const catalogue = enterpriseAdProductCatalogue();
    expect(catalogue.items.map((item) => item.product)).toEqual([...ENTERPRISE_AD_PRODUCTS]);
    expect(catalogue.items.find((item) => item.product === 'ctv')?.serving).toBe('none');
  });
});

describe('a contract line', () => {
  it('names every reason it cannot be sold', () => {
    expect(
      contractLineProblems({
        product: 'video',
        pricing: 'cpm',
        dailyCapMinor: 10,
        locationIds: [],
      }),
    ).toEqual(['no_adapter']);
    expect(
      contractLineProblems({
        product: 'enhanced_profile',
        pricing: 'cpm',
        dailyCapMinor: 10,
        locationIds: [],
      }),
    ).toEqual(['pricing_not_offered']);
    expect(
      contractLineProblems({
        product: 'showcase',
        pricing: 'cpc',
        dailyCapMinor: null,
        locationIds: [],
      }),
    ).toEqual(['cap_required']);
    expect(
      contractLineProblems({
        product: 'spotlight',
        pricing: 'flat_monthly',
        dailyCapMinor: 10,
        locationIds: [LOC_A, LOC_A],
      }),
    ).toEqual(['cap_not_metered', 'duplicate_location']);
    expect(
      contractLineProblems({
        product: 'enhanced_profile',
        pricing: 'flat_monthly',
        dailyCapMinor: null,
        locationIds: [LOC_A],
      }),
    ).toEqual([]);
  });

  it('covers every active location when it names none, else exactly those it names', () => {
    expect(contractLineCovers({ locationIds: [] }, LOC_B)).toBe(true);
    expect(contractLineCovers({ locationIds: [LOC_A] }, LOC_A)).toBe(true);
    expect(contractLineCovers({ locationIds: [LOC_A] }, LOC_B)).toBe(false);
  });
});

describe('an offered contract', () => {
  it('accepts whole months and refuses anything else', () => {
    expect(AdContractWriteSchema.safeParse(offer()).success).toBe(true);
    expect(AdContractWriteSchema.safeParse(offer({ endsOn: null })).success).toBe(true);
    expect(AdContractWriteSchema.safeParse(offer({ startsOn: '2026-10-02' })).success).toBe(false);
    expect(AdContractWriteSchema.safeParse(offer({ endsOn: '2027-03-30' })).success).toBe(false);
    // February in a leap year ends on the 29th.
    expect(AdContractWriteSchema.safeParse(offer({ endsOn: '2028-02-29' })).success).toBe(true);
    expect(AdContractWriteSchema.safeParse(offer({ endsOn: '2026-09-30' })).success).toBe(false);
  });

  it('refuses a placeholder line, a product sold twice and net terms past 90 days', () => {
    const placeholder = AdContractWriteSchema.safeParse(
      offer({ lines: [{ product: 'audio', pricing: 'cpm', priceMinor: 1, dailyCapMinor: 1 }] }),
    );
    expect(placeholder.success).toBe(false);
    expect(placeholder.error?.issues.some((issue) => issue.message === 'no_adapter')).toBe(true);
    expect(
      AdContractWriteSchema.safeParse(
        offer({
          lines: [
            { product: 'showcase', pricing: 'cpm', priceMinor: 1, dailyCapMinor: 1 },
            { product: 'showcase', pricing: 'cpc', priceMinor: 1, dailyCapMinor: 1 },
          ],
        }),
      ).success,
    ).toBe(false);
    expect(AdContractWriteSchema.safeParse(offer({ netDays: 91 })).success).toBe(false);
    expect(AdContractWriteSchema.safeParse(offer({ timezone: 'Mars/Olympus' })).success).toBe(
      false,
    );
  });

  it('moves only as the table says: an administrator offers and ends, the billing member accepts', () => {
    expect(canTransitionContract('offered', 'active', 'billing_member')).toBe(true);
    expect(canTransitionContract('offered', 'active', 'admin')).toBe(false);
    expect(canTransitionContract('active', 'ended', 'system')).toBe(true);
    expect(canTransitionContract('offered', 'ended', 'system')).toBe(false);
    expect(AD_CONTRACT_TRANSITIONS.ended).toEqual({});
  });

  it('is in force from its first day to its last, and only while active', () => {
    const contract = { status: 'active' as const, startsOn: '2026-10-01', endsOn: '2026-12-31' };
    expect(contractInForce(contract, '2026-09-30')).toBe(false);
    expect(contractInForce(contract, '2026-10-01')).toBe(true);
    expect(contractInForce(contract, '2026-12-31')).toBe(true);
    expect(contractInForce(contract, '2027-01-01')).toBe(false);
    expect(contractInForce({ ...contract, status: 'offered' }, '2026-11-01')).toBe(false);
    expect(contractInForce({ ...contract, endsOn: null }, '2030-01-01')).toBe(true);
  });
});

describe('invoicing terms', () => {
  it('bills completed days, or completed months', () => {
    expect(contractBillableBefore('daily', '2026-11-17')).toBe('2026-11-17');
    expect(contractBillableBefore('monthly', '2026-11-17')).toBe('2026-11-01');
  });

  it('owes a flat month once it has ended, inside the term, and never a month after it', () => {
    expect(completedContractMonths('2026-10-01', '2027-03-31', '2026-10-31')).toEqual([]);
    expect(completedContractMonths('2026-10-01', '2027-03-31', '2026-11-01')).toEqual(['2026-10']);
    expect(completedContractMonths('2026-11-01', null, '2027-02-14')).toEqual([
      '2026-11',
      '2026-12',
      '2027-01',
    ]);
    expect(completedContractMonths('2026-10-01', '2026-11-30', '2027-06-01')).toEqual([
      '2026-10',
      '2026-11',
    ]);
  });

  it('is due at the start of the local day net days after the period ends', () => {
    // Net 0: the next midnight in London (BST, UTC+1, on 1 October).
    expect(invoiceDueAt('2026-09-30', 0, 'Europe/London').toISOString()).toBe(
      '2026-09-30T23:00:00.000Z',
    );
    // Net 30 across the October clock change: GMT again by 31 October.
    expect(invoiceDueAt('2026-09-30', 30, 'Europe/London').toISOString()).toBe(
      '2026-10-31T00:00:00.000Z',
    );
    expect(invoiceDueAt('2026-12-31', 15, 'UTC').toISOString()).toBe('2027-01-16T00:00:00.000Z');
  });

  it('reads today in the contract’s own zone', () => {
    expect(contractToday(new Date('2026-10-31T23:30:00Z'), 'Asia/Tokyo')).toBe('2026-11-01');
    expect(contractToday(new Date('2026-10-31T23:30:00Z'), 'UTC')).toBe('2026-10-31');
  });
});

describe('which location a brand is drawn as', () => {
  const CITY = 'c1';
  const REGION = 'r1';
  const COUNTRY = 'k1';
  const locations = [
    { businessId: LOC_A, placeIds: [COUNTRY, REGION, CITY] },
    { businessId: LOC_B, placeIds: [COUNTRY, REGION, 'c2'] },
  ];

  it('is a location in the place asked about, whichever order the lineage is listed in', () => {
    expect(brandLocationFor(locations, [CITY, REGION, COUNTRY], first)).toBe(LOC_A);
    expect(brandLocationFor(locations, [COUNTRY, REGION, CITY], first)).toBe(LOC_A);
  });

  it('is nothing when no location is in that place — sharing a country is not being there', () => {
    expect(brandLocationFor(locations, [COUNTRY, REGION, 'c3'], first)).toBeNull();
  });

  it('rotates among the locations a region search finds, and among all of them with no place', () => {
    const prefersB = (id: string) => (id === LOC_B ? 2 : 1);
    expect(brandLocationFor(locations, [COUNTRY, REGION], prefersB)).toBe(LOC_B);
    expect(brandLocationFor(locations, undefined, prefersB)).toBe(LOC_B);
    expect(brandLocationFor([], undefined, prefersB)).toBeNull();
  });

  it('never answers a location outside the place (property)', () => {
    const place = fc.constantFrom('p1', 'p2', 'p3', 'p4');
    fc.assert(
      fc.property(
        fc.array(
          fc.record({ businessId: fc.uuid(), placeIds: fc.uniqueArray(place, { maxLength: 4 }) }),
          { maxLength: 6 },
        ),
        fc.uniqueArray(place, { minLength: 1, maxLength: 3 }),
        fc.integer(),
        (candidates, asked, salt) => {
          const chosen = brandLocationFor(candidates, asked, (id) => (id.length + salt) % 7);
          if (chosen === null) {
            expect(
              candidates.some((location) => asked.every((id) => location.placeIds.includes(id))),
            ).toBe(false);
          } else {
            const location = candidates.find((candidate) => candidate.businessId === chosen);
            expect(asked.every((id) => location?.placeIds.includes(id))).toBe(true);
          }
        },
      ),
    );
  });
});

describe('an organization’s campaign', () => {
  const body = (over: Record<string, unknown> = {}) => ({
    name: 'Autumn',
    product: 'showcase',
    objective: 'traffic',
    subject: { type: 'organization', id: ORG },
    creative: { headline: 'Visit us', cta: 'view' },
    ...over,
  });

  it('promotes only what its product may: a Showcase a brand or a location, a Spotlight a product', () => {
    expect(EnterpriseCampaignWriteSchema.safeParse(body()).success).toBe(true);
    expect(
      EnterpriseCampaignWriteSchema.safeParse(body({ subject: { type: 'business', id: LOC_A } }))
        .success,
    ).toBe(true);
    expect(
      EnterpriseCampaignWriteSchema.safeParse(body({ subject: { type: 'product', id: LOC_A } }))
        .success,
    ).toBe(false);
    expect(
      EnterpriseCampaignWriteSchema.safeParse(
        body({ product: 'spotlight', subject: { type: 'product', id: LOC_A } }),
      ).success,
    ).toBe(true);
    expect(EnterpriseCampaignWriteSchema.safeParse(body({ product: 'spotlight' })).success).toBe(
      false,
    );
    // An Enhanced Profile is a line, not a campaign.
    expect(
      EnterpriseCampaignWriteSchema.safeParse(body({ product: 'enhanced_profile' })).success,
    ).toBe(false);
  });
});

describe('the admin contract page (P101j)', () => {
  it('carries a total beside the items, and refuses anything else', async () => {
    const { AdContractPageSchema } = await import('../src/index.js');
    expect(AdContractPageSchema.safeParse({ items: [], total: 0 }).success).toBe(true);
    expect(AdContractPageSchema.safeParse({ items: [] }).success).toBe(false);
    expect(AdContractPageSchema.safeParse({ items: [], total: 0, next: null }).success).toBe(false);
  });
});
