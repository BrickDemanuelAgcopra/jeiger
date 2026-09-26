/**
 * TASK-092d · the staging `fee_schedule` fixtures (PRD §12 q789): every launch
 * stream priced in the pilot country, the plan variants, no global row, and
 * nothing a console would refuse.
 */

import {
  FeeScheduleInputSchema,
  LAUNCH_FEE_STREAMS,
  revenueStreamsOf,
  type FeeScheduleRow,
} from '@jeiger/contracts';
import { describe, expect, it, vi } from 'vitest';

import { StagingSeedLedger } from '../../../src/infra/staging-seed/staging-seed.ledger.js';
import { SEED_PLAN_KIND } from '../../../src/modules/entitlement/staging-seed.contributor.js';
import type { FeeService } from '../../../src/modules/monetization/fees/fee.service.js';
import {
  FIXTURE_NOTE,
  MonetizationStagingSeedContributor,
  stagingFeeFixtures,
} from '../../../src/modules/monetization/staging-seed.contributor.js';
import type { StagingSeedRegistry } from '../../../src/infra/staging-seed/staging-seed.registry.js';
import type { StagingSeedContributor } from '../../../src/infra/staging-seed/staging-seed.types.js';

const PLANS: Readonly<Record<string, string>> = {
  premium: '92d92d92-dddd-4ddd-8ddd-000000000001',
  organizer_pro: '92d92d92-dddd-4ddd-8ddd-000000000002',
};

function asRows(fixtures: ReturnType<typeof stagingFeeFixtures>['fixtures']): FeeScheduleRow[] {
  return fixtures.map(({ id, input }) => ({
    id,
    stream: input.stream,
    region: input.region ?? null,
    planId: input.planId ?? null,
    partnerId: input.partnerId ?? null,
    effectiveDate: input.effectiveDate,
    feeType: input.feeType,
    value: input.value ?? null,
    tiers: input.tiers ?? null,
    currency: input.currency,
    min: input.min ?? null,
    max: input.max ?? null,
    active: input.active,
    note: input.note ?? null,
    updatedBy: null,
    updatedAt: input.effectiveDate,
  }));
}

describe('stagingFeeFixtures', () => {
  const { fixtures, missingPlans } = stagingFeeFixtures((slug) => PLANS[slug]);

  it('prices every launch stream in CA, in CAD, and is a fee the console would accept', () => {
    expect(missingPlans).toEqual([]);
    const regionRows = fixtures.filter((fixture) => fixture.input.planId === null);
    expect(regionRows.map((fixture) => fixture.input.stream)).toEqual([...LAUNCH_FEE_STREAMS]);
    for (const { input } of fixtures) {
      expect(FeeScheduleInputSchema.parse(input)).toEqual(input);
      expect(input.region, input.stream).toBe('CA');
      expect(input.currency, input.stream).toBe('CAD');
      expect(input.note, input.stream).toBe(FIXTURE_NOTE);
    }
  });

  it('writes no global row, which would fail every charge in another currency', () => {
    expect(fixtures.every((fixture) => fixture.input.region !== null)).toBe(true);
  });

  it('has plan variants, each for a plan that exists', () => {
    const variants = fixtures.filter((fixture) => fixture.input.planId !== null);
    expect(variants.map((fixture) => [fixture.input.stream, fixture.input.planId])).toEqual([
      ['ticket_fee', PLANS.premium],
      ['commission_venue_booking', PLANS.organizer_pro],
    ]);
  });

  it('derives its ids, so a rerun names the same rows', () => {
    const again = stagingFeeFixtures((slug) => PLANS[slug]).fixtures;
    expect(again.map((fixture) => fixture.id)).toEqual(fixtures.map((fixture) => fixture.id));
    expect(new Set(fixtures.map((fixture) => fixture.id)).size).toBe(fixtures.length);
    for (const { id } of fixtures) expect(id.startsWith('5eed0004-')).toBe(true);
  });

  it('leaves no launch stream unpriced in the Revenue Streams read', () => {
    const read = revenueStreamsOf(asRows(fixtures), new Date('2026-09-26T00:00:00.000Z'));
    expect(read.launch).toEqual({ total: 13, priced: 13, scheduled: 0, unpriced: 0 });
    const ticket = read.streams.find((stream) => stream.stream === 'ticket_fee');
    expect(ticket?.coverage.regions).toEqual(['CA']);
    expect(ticket?.coverage.planIds).toEqual([PLANS.premium]);
    expect(ticket?.coverage.global).toBe(false);
  });

  it('reports a plan it cannot find instead of writing a row with no plan', () => {
    const partial = stagingFeeFixtures((slug) => (slug === 'premium' ? PLANS.premium : undefined));
    expect(partial.missingPlans).toEqual(['organizer_pro']);
    expect(partial.fixtures.filter((fixture) => fixture.input.planId !== null)).toHaveLength(1);
  });
});

describe('MonetizationStagingSeedContributor', () => {
  it('writes the fixtures through FeeService and reports what it deferred', async () => {
    const seedFixtures = vi.fn().mockResolvedValue(14);
    const contributor = new MonetizationStagingSeedContributor(
      { register: vi.fn() } as unknown as StagingSeedRegistry,
      { seedFixtures } as unknown as FeeService,
    );
    const ledger = new StagingSeedLedger();
    ledger.put(SEED_PLAN_KIND, 'premium', PLANS.premium ?? '');

    const outcome = await contributor.seed(ledger);

    expect(seedFixtures).toHaveBeenCalledOnce();
    const [written] = seedFixtures.mock.calls[0] as [{ id: string }[]];
    expect(written).toHaveLength(14);
    expect(outcome.written).toEqual({ fee_schedule: 14 });
    expect(Object.keys(outcome.deferred ?? {}).toSorted()).toEqual([
      'fee_schedule:global',
      'fee_schedule:organizer_pro',
    ]);
    // No `needs`: an unmet one would stop every later contributor (see the class).
    expect((contributor as StagingSeedContributor).needs).toBeUndefined();
  });

  it('still prices every launch stream when no plan was published, deferring both variants', async () => {
    const seedFixtures = vi.fn().mockResolvedValue(13);
    const contributor = new MonetizationStagingSeedContributor(
      { register: vi.fn() } as unknown as StagingSeedRegistry,
      { seedFixtures } as unknown as FeeService,
    );

    const outcome = await contributor.seed(new StagingSeedLedger());

    const [written] = seedFixtures.mock.calls[0] as [{ input: { planId: string | null } }[]];
    expect(written).toHaveLength(13);
    expect(written.every((fixture) => fixture.input.planId === null)).toBe(true);
    expect(Object.keys(outcome.deferred ?? {}).toSorted()).toEqual([
      'fee_schedule:global',
      'fee_schedule:organizer_pro',
      'fee_schedule:premium',
    ]);
  });
});
