/**
 * Syndicated advertising's pure rules (TASK-106e · `MON-3`): when a campaign
 * runs at a network, the revenue share, and the network lifecycle.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  AD_CAMPAIGN_KINDS,
  AD_CAMPAIGN_STATUSES,
  AD_NETWORK_STATUSES,
  AD_SYNDICATION_STATUSES,
  AdNetworkDeliveryRowSchema,
  AdNetworkPatchSchema,
  AdNetworkWriteSchema,
  campaignCanSyndicate,
  canTransitionAdNetwork,
  syndicationActionFor,
  syndicationShareOf,
  syndicationWanted,
  type SyndicationFacts,
} from '../src/index.js';

const facts = fc.record<SyndicationFacts>({
  switchedOn: fc.boolean(),
  optedIn: fc.boolean(),
  campaignLive: fc.boolean(),
  networkActive: fc.boolean(),
  adapterRegistered: fc.boolean(),
});
const status = fc.option(fc.constantFrom(...AD_SYNDICATION_STATUSES), { nil: null });

describe('syndicationActionFor', () => {
  it('runs a campaign at a network only when all five facts hold', () => {
    fc.assert(
      fc.property(facts, (state) => {
        expect(syndicationWanted(state)).toBe(Object.values(state).every(Boolean));
      }),
    );
  });

  it('syncs what is wanted and not synced, withdraws what is synced and not wanted', () => {
    fc.assert(
      fc.property(status, facts, (current, state) => {
        const action = syndicationActionFor(current, state);
        const wanted = syndicationWanted(state);
        if (action === 'sync') {
          expect(wanted).toBe(true);
          expect(current).not.toBe('synced');
        }
        if (action === 'withdraw') {
          expect(wanted).toBe(false);
          expect(current).toBe('synced');
          expect(state.adapterRegistered).toBe(true);
        }
        if (action === 'none') {
          expect(
            (wanted && current === 'synced') ||
              (!wanted && (current !== 'synced' || !state.adapterRegistered)),
          ).toBe(true);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('withdraws when the switch goes off, the business opts out or the campaign stops', () => {
    const all: SyndicationFacts = {
      switchedOn: true,
      optedIn: true,
      campaignLive: true,
      networkActive: true,
      adapterRegistered: true,
    };
    expect(syndicationActionFor(null, all)).toBe('sync');
    expect(syndicationActionFor('failed', all)).toBe('sync');
    expect(syndicationActionFor('synced', all)).toBe('none');
    for (const key of ['switchedOn', 'optedIn', 'campaignLive', 'networkActive'] as const) {
      expect(syndicationActionFor('synced', { ...all, [key]: false }), key).toBe('withdraw');
    }
    // Nobody to tell: it stays synced until the adapter is back.
    expect(syndicationActionFor('synced', { ...all, adapterRegistered: false })).toBe('none');
  });
});

describe('syndicationShareOf', () => {
  const terms = fc.oneof(
    fc.constant(null),
    fc.record({
      feeType: fc.constant('pct' as const),
      value: fc.integer({ min: 0, max: 10_000 }),
      tiers: fc.constant(null),
      min: fc.option(fc.integer({ min: 0, max: 10_000 }), { nil: null }),
      max: fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }),
    }),
    fc.record({
      feeType: fc.constant('fixed' as const),
      value: fc.integer({ min: 0, max: 100_000 }),
      tiers: fc.constant(null),
      min: fc.constant(null),
      max: fc.constant(null),
    }),
  );

  it('splits the gross exactly, never giving the network more than was spent', () => {
    fc.assert(
      fc.property(terms, fc.integer({ min: 0, max: 100_000_000 }), (fixed, gross) => {
        const share = syndicationShareOf(fixed, gross);
        expect(Number.isInteger(share.networkShareMinor)).toBe(true);
        expect(share.networkShareMinor).toBeGreaterThanOrEqual(0);
        expect(share.networkShareMinor).toBeLessThanOrEqual(gross);
        expect(share.networkShareMinor + share.netMinor).toBe(gross);
        if (fixed === null) expect(share.networkShareMinor).toBe(0);
      }),
      { numRuns: 2000 },
    );
  });

  it('applies a percentage, in basis points as every `pct` row is', () => {
    const pct = { feeType: 'pct' as const, value: 3000, tiers: null, min: null, max: null };
    expect(syndicationShareOf(pct, 10_000)).toEqual({ networkShareMinor: 3000, netMinor: 7000 });
  });
});

describe('networks', () => {
  it('retires for good', () => {
    for (const from of AD_NETWORK_STATUSES) {
      for (const to of AD_NETWORK_STATUSES) {
        const allowed =
          (from === 'draft' && to !== 'draft') || (from === 'active' && to === 'retired');
        expect(canTransitionAdNetwork(from, to), `${from} → ${to}`).toBe(allowed);
      }
    }
  });

  it('keys networks and adapters in lower case', () => {
    expect(
      AdNetworkWriteSchema.safeParse({ key: 'acme_ads', name: 'Acme', adapter: 'acme' }).success,
    ).toBe(true);
    expect(
      AdNetworkWriteSchema.safeParse({ key: 'Acme', name: 'Acme', adapter: 'acme' }).success,
    ).toBe(false);
    expect(
      AdNetworkWriteSchema.safeParse({ key: '1acme', name: 'Acme', adapter: 'acme' }).success,
    ).toBe(false);
    expect(AdNetworkPatchSchema.safeParse({}).success).toBe(false);
  });

  it('parses what a network reports, and refuses what it should not say', () => {
    const row = {
      externalRef: 'x-1',
      impressions: 10,
      clicks: 1,
      grossMinor: 250,
      currency: 'GBP',
    };
    expect(AdNetworkDeliveryRowSchema.safeParse(row).success).toBe(true);
    expect(AdNetworkDeliveryRowSchema.safeParse({ ...row, grossMinor: -1 }).success).toBe(false);
    expect(AdNetworkDeliveryRowSchema.safeParse({ ...row, grossMinor: 2.5 }).success).toBe(false);
    expect(AdNetworkDeliveryRowSchema.safeParse({ ...row, userId: 'u' }).success).toBe(false);
  });
});

describe('which campaigns may reach networks or be booked (P106q)', () => {
  it('is an auction campaign that is not rejected, cancelled or completed', () => {
    for (const kind of AD_CAMPAIGN_KINDS) {
      for (const campaignStatus of AD_CAMPAIGN_STATUSES) {
        const expected =
          kind === 'auction' && !['rejected', 'cancelled', 'completed'].includes(campaignStatus);
        expect(
          campaignCanSyndicate({ kind, status: campaignStatus }),
          `${kind} ${campaignStatus}`,
        ).toBe(expected);
      }
    }
  });
});
