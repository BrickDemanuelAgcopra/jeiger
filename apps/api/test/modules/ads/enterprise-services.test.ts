/**
 * The enterprise contract manager and an organization's campaigns (P101c ·
 * `ADS-3`; ADR-143 §1–§2): who may offer, change, accept and end a contract,
 * and what an organization may build under one — each refusal named by the
 * reason a client words.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  AdContractWriteSchema,
  AdTargetingSchema,
  EnterpriseCampaignWriteSchema,
  type AdContractWrite,
  type AdRejectReason,
  type EnterpriseCampaignWrite,
} from '@jeiger/contracts';

import { AdsRejectedError } from '../../../src/modules/ads/ads.errors.js';
import type {
  AdCampaignRow,
  AdContractLineRow,
  AdContractRow,
} from '../../../src/modules/ads/entities/ads.entities.js';
import { AdContractService } from '../../../src/modules/ads/enterprise/ad-contract.service.js';
import { EnterpriseCampaignService } from '../../../src/modules/ads/enterprise/enterprise-campaign.service.js';
import type { OrganizationFacts } from '../../../src/modules/business/organizations/organization-locations.port.js';
import { fakeConfig } from './support/ads-fakes.js';

const id = (n: number) => `10c10c10-2222-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id(1);
const PAYER = id(2);
const ADMIN = id(3);
const LOC_A = id(11);
const LOC_B = id(12);
const STRANGER = id(13);
const PRODUCT_A = id(21);
const NOW = new Date('2026-11-10T12:00:00Z');

async function refusal(work: () => Promise<unknown>): Promise<AdRejectReason> {
  try {
    await work();
  } catch (error) {
    if (error instanceof AdsRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

function contractRow(over: Partial<AdContractRow> = {}): AdContractRow {
  return {
    id: id(900),
    organizationId: ORG,
    status: 'offered',
    billingStatus: 'active',
    currency: 'GBP',
    timezone: 'Europe/London',
    invoicePeriod: 'monthly',
    netDays: 30,
    startsOn: '2026-11-01',
    endsOn: '2027-04-30',
    note: null,
    billingUserId: null,
    acceptedBy: null,
    acceptedAt: null,
    endedBy: null,
    endedAt: null,
    endNote: null,
    createdBy: ADMIN,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function line(over: Partial<AdContractLineRow> = {}): AdContractLineRow {
  return {
    id: id(700),
    contractId: id(900),
    product: 'showcase',
    pricing: 'cpm',
    priceMinor: '900',
    dailyCapMinor: '50',
    locationIds: [],
    ...over,
  };
}

/** An in-memory `EnterpriseAdsStore` over one contract. */
function enterpriseStore(initial: AdContractRow | null, lines: AdContractLineRow[] = [line()]) {
  let contract = initial;
  const patches: Partial<AdContractRow>[] = [];
  return {
    patches,
    current: () => contract,
    transaction: async <T>(work: (manager: never) => Promise<T>) => work({} as never),
    openContractOf: async () =>
      contract !== null && ['offered', 'active'].includes(contract.status) ? contract : null,
    insertContract: vi.fn(async () => contractRow()),
    replaceLines: vi.fn(async () => undefined),
    findContract: async () => contract,
    lockContract: async () => contract,
    patchContract: async (_m: unknown, _id: string, patch: Partial<AdContractRow>) => {
      patches.push(patch);
      if (contract !== null) contract = { ...contract, ...patch };
    },
    linesOf: async (ids: string[]) => new Map(ids.map((contractId) => [contractId, lines])),
    runningCampaignsOfContract: async () => [] as AdCampaignRow[],
  };
}

function organizations(status: OrganizationFacts['status'] = 'active') {
  return {
    organizationOf: async (organizationId: string): Promise<OrganizationFacts | null> =>
      organizationId === ORG ? { id: ORG, name: 'Brand', status, ownerUserId: PAYER } : null,
    activeLocationsOf: async () => [
      { businessId: LOC_A, name: 'A', storeCode: 'A1' },
      { businessId: LOC_B, name: 'B', storeCode: 'B1' },
    ],
    activeOrganizationOf: async (businessId: string) =>
      businessId === LOC_A || businessId === LOC_B ? ORG : null,
    organizationsOfBusinessesDuring: async () => new Map(),
  };
}

function contractService(
  store: ReturnType<typeof enterpriseStore>,
  options: { status?: OrganizationFacts['status']; card?: boolean } = {},
) {
  const audit = { record: vi.fn(async () => undefined) };
  const invalidate = vi.fn();
  const service = new AdContractService(
    store as never,
    { transition: vi.fn(async () => undefined) } as never,
    { changed: vi.fn(async () => undefined) } as never,
    audit as never,
    { invalidate } as never,
    { hasSavedMethod: async () => options.card ?? true } as never,
    organizations(options.status) as never,
  );
  return { service, audit, invalidate };
}

const offer = (over: Record<string, unknown> = {}): AdContractWrite =>
  AdContractWriteSchema.parse({
    organizationId: ORG,
    currency: 'GBP',
    timezone: 'Europe/London',
    invoicePeriod: 'monthly',
    netDays: 30,
    startsOn: '2026-11-01',
    endsOn: '2027-04-30',
    lines: [{ product: 'showcase', pricing: 'cpm', priceMinor: 900, dailyCapMinor: 50 }],
    ...over,
  });

describe('offering a contract', () => {
  it('records the offer and audits its terms', async () => {
    const store = enterpriseStore(null);
    const { service, audit } = contractService(store);
    await service.offer(offer(), ADMIN);
    expect(store.insertContract).toHaveBeenCalledOnce();
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ads.contract.offer', actorId: ADMIN }),
      expect.anything(),
    );
  });

  it('refuses a second open contract, an inactive or unknown organization, and a stranger listing', async () => {
    expect(
      await refusal(() =>
        contractService(enterpriseStore(contractRow())).service.offer(offer(), ADMIN),
      ),
    ).toBe('contract_open');
    expect(
      await refusal(() =>
        contractService(enterpriseStore(null), { status: 'suspended' }).service.offer(
          offer(),
          ADMIN,
        ),
      ),
    ).toBe('enterprise_unavailable');
    expect(
      await refusal(() =>
        contractService(enterpriseStore(null)).service.offer(
          offer({ organizationId: STRANGER }),
          ADMIN,
        ),
      ),
    ).toBe('not_found');
    expect(
      await refusal(() =>
        contractService(enterpriseStore(null)).service.offer(
          offer({
            lines: [
              {
                product: 'enhanced_profile',
                pricing: 'flat_monthly',
                priceMinor: 100,
                locationIds: [LOC_A, STRANGER],
              },
            ],
          }),
          ADMIN,
        ),
      ),
    ).toBe('location_not_covered');
  });

  it('changes only while offered: an accepted contract is what its billing member agreed to', async () => {
    const offered = enterpriseStore(contractRow());
    await contractService(offered).service.update(id(900), offer({ netDays: 45 }), ADMIN);
    expect(offered.patches[0]).toMatchObject({ netDays: 45 });
    expect(offered.replaceLines).toHaveBeenCalledOnce();

    const active = enterpriseStore(contractRow({ status: 'active', acceptedAt: NOW }));
    expect(
      await refusal(() => contractService(active).service.update(id(900), offer(), ADMIN)),
    ).toBe('invalid_transition');
  });
});

describe('accepting a contract', () => {
  it('makes the accepting billing member the payer, and serving notices at once', async () => {
    const store = enterpriseStore(contractRow());
    const { service, invalidate } = contractService(store);
    await service.accept(ORG, id(900), PAYER, NOW);
    expect(store.current()).toMatchObject({
      status: 'active',
      billingUserId: PAYER,
      acceptedBy: PAYER,
      acceptedAt: NOW,
    });
    expect(invalidate).toHaveBeenCalled();
  });

  it('refuses without a saved card, for another organization, twice, or past its term', async () => {
    expect(
      await refusal(() =>
        contractService(enterpriseStore(contractRow()), { card: false }).service.accept(
          ORG,
          id(900),
          PAYER,
          NOW,
        ),
      ),
    ).toBe('no_billing');
    expect(
      await refusal(() =>
        contractService(enterpriseStore(contractRow({ organizationId: STRANGER }))).service.accept(
          ORG,
          id(900),
          PAYER,
          NOW,
        ),
      ),
    ).toBe('not_found');
    expect(
      await refusal(() =>
        contractService(
          enterpriseStore(contractRow({ status: 'active', acceptedAt: NOW })),
        ).service.accept(ORG, id(900), PAYER, NOW),
      ),
    ).toBe('invalid_transition');
    expect(
      await refusal(() =>
        contractService(enterpriseStore(contractRow({ endsOn: '2026-10-31' }))).service.accept(
          ORG,
          id(900),
          PAYER,
          NOW,
        ),
      ),
    ).toBe('invalid_transition');
    expect(
      await refusal(() =>
        contractService(enterpriseStore(contractRow()), { status: 'suspended' }).service.accept(
          ORG,
          id(900),
          PAYER,
          NOW,
        ),
      ),
    ).toBe('enterprise_unavailable');
  });
});

describe('ending a contract', () => {
  it('only an administrator ends an offer; the daily run ends only an active one', async () => {
    const offered = enterpriseStore(contractRow());
    const { service, audit } = contractService(offered);
    await service.end(id(900), 'withdrawn', ADMIN);
    expect(offered.current()?.status).toBe('ended');
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ads.contract.end' }),
      expect.anything(),
    );
    expect(await refusal(() => service.end(id(900), 'again', ADMIN))).toBe('invalid_transition');
  });
});

/* ---------------------------------------------------------- campaigns */

function campaignService(
  options: {
    contract?: AdContractRow | null;
    lines?: AdContractLineRow[];
    organization?: OrganizationFacts['status'];
    existing?: AdCampaignRow;
  } = {},
) {
  const store = enterpriseStore(
    options.contract === undefined
      ? contractRow({ status: 'active', acceptedAt: NOW })
      : options.contract,
    options.lines,
  );
  const org = organizations(options.organization);
  const inserted: unknown[] = [];
  const ads = {
    transaction: async <T>(work: (manager: never) => Promise<T>) => work({} as never),
    insertCampaign: vi.fn(async (_m: unknown, row: Record<string, unknown>) => {
      inserted.push(row);
      return { id: id(500), ...row } as unknown as AdCampaignRow;
    }),
    findCampaign: async () => options.existing ?? null,
    lockCampaign: async () => options.existing ?? null,
    transition: vi.fn(async () => undefined),
    patchCampaign: vi.fn(async () => undefined),
  };
  const subjects = {
    organizationOf: org.organizationOf,
    assertOrganizationOwned: async (_org: string, subject: { type: string; id: string }) => {
      if (subject.type === 'business' && subject.id === STRANGER) {
        throw new AdsRejectedError('subject_not_owned', 'not yours');
      }
    },
    assertOrganizationImage: async () => undefined,
    listingOf: async (subject: { type: string; id: string }) =>
      subject.type === 'business' ? subject.id : subject.type === 'product' ? LOC_A : null,
  };
  const service = new EnterpriseCampaignService(
    ads as never,
    store as never,
    subjects as never,
    { changed: vi.fn(async () => undefined) } as never,
    fakeConfig() as never,
  );
  return { service, ads, inserted };
}

const write = (over: Record<string, unknown> = {}): EnterpriseCampaignWrite =>
  EnterpriseCampaignWriteSchema.parse({
    name: 'Autumn',
    product: 'showcase',
    objective: 'traffic',
    subject: { type: 'organization', id: ORG },
    creative: { headline: 'Visit us', cta: 'view' },
    ...over,
  });

describe('an organization’s campaign', () => {
  it('is drafted under the line of its product, in the contract’s currency and zone, bidding nothing', async () => {
    const { service, inserted } = campaignService();
    await service.create(ORG, PAYER, write(), NOW);
    expect(inserted[0]).toMatchObject({
      organizationId: ORG,
      businessId: null,
      kind: 'enterprise',
      status: 'draft',
      enterpriseProduct: 'showcase',
      contractLineId: id(700),
      placements: ['search'],
      bidModel: null,
      dailyBudgetMinor: null,
      currency: 'GBP',
      timezone: 'Europe/London',
      targeting: AdTargetingSchema.parse({}),
    });
  });

  it('is refused with no accepted contract, for a product it does not sell, or past its term', async () => {
    expect(
      await refusal(() =>
        campaignService({ contract: null }).service.create(ORG, PAYER, write(), NOW),
      ),
    ).toBe('no_contract');
    expect(
      await refusal(() =>
        campaignService({ contract: contractRow() }).service.create(ORG, PAYER, write(), NOW),
      ),
    ).toBe('no_contract');
    expect(
      await refusal(() =>
        campaignService().service.create(
          ORG,
          PAYER,
          write({ product: 'spotlight', subject: { type: 'product', id: PRODUCT_A } }),
          NOW,
        ),
      ),
    ).toBe('no_contract');
    expect(
      await refusal(() =>
        campaignService({
          contract: contractRow({ status: 'active', acceptedAt: NOW, endsOn: '2026-10-31' }),
        }).service.create(ORG, PAYER, write(), NOW),
      ),
    ).toBe('no_contract');
  });

  it('is refused for a suspended organization, a listing not its own, or one the line does not cover', async () => {
    expect(
      await refusal(() =>
        campaignService({ organization: 'suspended' }).service.create(ORG, PAYER, write(), NOW),
      ),
    ).toBe('enterprise_unavailable');
    expect(
      await refusal(() =>
        campaignService().service.create(
          ORG,
          PAYER,
          write({ subject: { type: 'business', id: STRANGER } }),
          NOW,
        ),
      ),
    ).toBe('subject_not_owned');
    expect(
      await refusal(() =>
        campaignService({ lines: [line({ locationIds: [LOC_B] })] }).service.create(
          ORG,
          PAYER,
          write({ subject: { type: 'business', id: LOC_A } }),
          NOW,
        ),
      ),
    ).toBe('location_not_covered');
  });

  it('is never another organization’s, and a submitted one runs as reviewed', async () => {
    const theirs = {
      id: id(500),
      organizationId: STRANGER,
      status: 'draft',
    } as unknown as AdCampaignRow;
    expect(
      await refusal(() => campaignService({ existing: theirs }).service.get(ORG, id(500))),
    ).toBe('not_found');
    const live = { ...theirs, organizationId: ORG, status: 'active' } as AdCampaignRow;
    expect(
      await refusal(() =>
        campaignService({ existing: live }).service.update(ORG, id(500), PAYER, write(), NOW),
      ),
    ).toBe('creative_locked');
  });
});
