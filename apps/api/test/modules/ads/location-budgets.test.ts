/**
 * A budget per location — the rule and the write (TASK-335 · `ADS-5`).
 *
 * Serving is in `enterprise-placements.test.ts`, beside the line's own cap.
 */

import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  CampaignLocationBudgetsSchema,
  locationBudgetId,
  locationsWithBudgetLeft,
} from '@jeiger/contracts';

import { EnterpriseCampaignService } from '../../../src/modules/ads/enterprise/enterprise-campaign.service.js';

const ORG = '10c10c10-0000-4000-8000-000000000001';
const CAMPAIGN = '10c10c10-0000-4000-8000-000000000101';
const LOC_A = '10c10c10-0000-4000-8000-000000000011';
const LOC_B = '10c10c10-0000-4000-8000-000000000012';
const STRANGER = '10c10c10-0000-4000-8000-000000000099';
const ACTOR = '10c10c10-0000-4000-8000-000000000002';

const at = (businessId: string) => ({ businessId });

describe('which locations still have budget', () => {
  it('keeps a location with no budget, and one under its budget; drops one at it', () => {
    const budgets = new Map([
      [LOC_A, 2],
      [LOC_B, 2],
    ]);
    expect(
      locationsWithBudgetLeft(
        [at(LOC_A), at(LOC_B), at(STRANGER)],
        budgets,
        new Map([
          [LOC_A, 2000],
          [LOC_B, 1999],
        ]),
      ).map((location) => location.businessId),
    ).toEqual([LOC_B, STRANGER]);
  });

  it('never drops a location that states no budget, and never keeps one at or over its own', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            budget: fc.option(fc.integer({ min: 1, max: 1000 }), { nil: undefined }),
            spent: fc.integer({ min: 0, max: 2_000_000 }),
          }),
          { maxLength: 12 },
        ),
        (rows) => {
          const locations = rows.map((_, index) => at(`loc-${String(index)}`));
          const budgets = new Map(
            rows.flatMap((row, index) =>
              row.budget === undefined ? [] : [[`loc-${String(index)}`, row.budget] as const],
            ),
          );
          const spent = new Map(rows.map((row, index) => [`loc-${String(index)}`, row.spent]));
          const kept = new Set(
            locationsWithBudgetLeft(locations, budgets, spent).map((l) => l.businessId),
          );
          for (const [index, row] of rows.entries()) {
            const id = `loc-${String(index)}`;
            const expected = row.budget === undefined || row.spent < row.budget * 1000;
            expect(kept.has(id)).toBe(expected);
          }
        },
      ),
    );
  });

  it('is counted under its own id, apart from the campaign’s and the line’s', () => {
    expect(locationBudgetId(CAMPAIGN, LOC_A)).toBe(`loc:${CAMPAIGN}:${LOC_A}`);
    expect(locationBudgetId(CAMPAIGN, LOC_A)).not.toBe(locationBudgetId(CAMPAIGN, LOC_B));
  });
});

describe('the list a campaign states', () => {
  it('names each location once, with a positive whole amount', () => {
    const ok = { budgets: [{ businessId: LOC_A, dailyBudgetMinor: 500 }] };
    expect(CampaignLocationBudgetsSchema.safeParse(ok).success).toBe(true);
    expect(CampaignLocationBudgetsSchema.safeParse({ budgets: [] }).success).toBe(true);
    for (const budgets of [
      [ok.budgets[0], ok.budgets[0]],
      [{ businessId: LOC_A, dailyBudgetMinor: 0 }],
      [{ businessId: LOC_A, dailyBudgetMinor: 1.5 }],
      [{ businessId: LOC_A, dailyBudgetMinor: 500, currency: 'USD' }],
    ]) {
      expect(CampaignLocationBudgetsSchema.safeParse({ budgets }).success).toBe(false);
    }
  });
});

function service(campaign: { organizationId: string; subjectType: string } | null) {
  const saved = new Map<string, Map<string, number>>();
  const store = {
    locationBudgetsOf: vi.fn(async () => saved),
    replaceLocationBudgets: vi.fn(
      async (id: string, rows: { businessId: string; dailyBudgetMinor: number }[]) => {
        saved.set(id, new Map(rows.map((row) => [row.businessId, row.dailyBudgetMinor])));
      },
    ),
  };
  const campaigns = new EnterpriseCampaignService(
    {
      findCampaign: async () => (campaign === null ? null : { id: CAMPAIGN, ...campaign }),
    } as never,
    store as never,
    {
      brandLocations: async () => [
        { businessId: LOC_A, placeIds: [] },
        { businessId: LOC_B, placeIds: [] },
      ],
    } as never,
    {} as never,
    {} as never,
  );
  return { campaigns, store };
}

describe('stating the budgets', () => {
  const BRAND = { organizationId: ORG, subjectType: 'organization' };

  it('replaces the whole list, and reads back what was saved', async () => {
    const { campaigns, store } = service(BRAND);
    expect(
      await campaigns.setLocationBudgets(ORG, CAMPAIGN, ACTOR, [
        { businessId: LOC_A, dailyBudgetMinor: 500 },
      ]),
    ).toEqual([{ businessId: LOC_A, dailyBudgetMinor: 500 }]);
    expect(store.replaceLocationBudgets).toHaveBeenCalledWith(
      CAMPAIGN,
      [{ businessId: LOC_A, dailyBudgetMinor: 500 }],
      ACTOR,
    );
    // An empty list removes every budget.
    expect(await campaigns.setLocationBudgets(ORG, CAMPAIGN, ACTOR, [])).toEqual([]);
  });

  it('refuses a location that is not the organization’s, and writes nothing', async () => {
    const { campaigns, store } = service(BRAND);
    await expect(
      campaigns.setLocationBudgets(ORG, CAMPAIGN, ACTOR, [
        { businessId: LOC_A, dailyBudgetMinor: 500 },
        { businessId: STRANGER, dailyBudgetMinor: 500 },
      ]),
    ).rejects.toMatchObject({ reason: 'location_not_covered', details: { businessId: STRANGER } });
    expect(store.replaceLocationBudgets).not.toHaveBeenCalled();
  });

  it('refuses a campaign that promotes one location, and another organization’s campaign', async () => {
    const single = service({ organizationId: ORG, subjectType: 'business' });
    await expect(
      single.campaigns.setLocationBudgets(ORG, CAMPAIGN, ACTOR, []),
    ).rejects.toMatchObject({ reason: 'location_not_covered' });

    const other = service({ organizationId: STRANGER, subjectType: 'organization' });
    await expect(other.campaigns.locationBudgets(ORG, CAMPAIGN)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(
      other.campaigns.setLocationBudgets(ORG, CAMPAIGN, ACTOR, []),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('an operator reading the budgets', () => {
  it('reads any organization’s campaign, without naming the organization', async () => {
    const { campaigns } = service({ organizationId: STRANGER, subjectType: 'organization' });
    await campaigns.setLocationBudgets(STRANGER, CAMPAIGN, ACTOR, []);
    expect(await campaigns.locationBudgetsOfCampaign(CAMPAIGN)).toEqual([]);
  });

  it('answers what the organization stated, and an empty list for a campaign with none', async () => {
    const { campaigns, store } = service({ organizationId: ORG, subjectType: 'organization' });
    await campaigns.setLocationBudgets(ORG, CAMPAIGN, ACTOR, [
      { businessId: LOC_B, dailyBudgetMinor: 250 },
    ]);
    expect(await campaigns.locationBudgetsOfCampaign(CAMPAIGN)).toEqual([
      { businessId: LOC_B, dailyBudgetMinor: 250 },
    ]);
    // Reading writes nothing.
    expect(store.replaceLocationBudgets).toHaveBeenCalledTimes(1);

    const single = service({ organizationId: ORG, subjectType: 'business' });
    expect(await single.campaigns.locationBudgetsOfCampaign(CAMPAIGN)).toEqual([]);
  });

  it('is a 404 for a campaign that does not exist', async () => {
    const { campaigns, store } = service(null);
    await expect(campaigns.locationBudgetsOfCampaign(CAMPAIGN)).rejects.toMatchObject({
      reason: 'not_found',
    });
    expect(store.locationBudgetsOf).not.toHaveBeenCalled();
  });
});
