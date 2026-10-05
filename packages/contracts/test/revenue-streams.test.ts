/**
 * TASK-092d · the Revenue Streams read: which requirement names each stream,
 * the state of every `fee_schedule` row at an instant, and "unpriced" said as
 * such.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  FEE_STREAMS,
  FEE_STREAM_CATALOGUE,
  LAUNCH_FEE_STREAMS,
  REVENUE_WAVE_REQUIREMENT,
  RevenueStreamsResponseSchema,
  feeRowStatesAt,
  rankFeeCandidates,
  revenueStreamsOf,
  type FeeScheduleRow,
  type FeeStream,
} from '../src/index.js';

/** PRD `MON-2`, verbatim. */
const MON_2 =
  'Launch streams: ad auction/CPC, page upgrades, consumer and organizer subscriptions, consumables, ' +
  'ticket/dues fees, transaction commissions (venue bookings, gifts, cost-share settlements, ' +
  'RPS-loser payments), gift fees';
/** PRD `MON-3`, verbatim. */
const MON_3 =
  'Second-wave streams: restaurant SaaS add-ons, syndicated and email ads, Certified Partner ' +
  'Program, Places-style API tiers, data licensing, dynamic pricing, lifetime plans, virtual goods';
/** PRD `MON-4`, verbatim. */
const MON_4 = 'Later streams: white-label/multi-brand, SDK licensing, partnerships/affiliates';

const AT = new Date('2026-09-26T12:00:00.000Z');
const PLAN = '92d92d92-aaaa-4aaa-8aaa-92d92d92d901';

let counter = 0;
function row(overrides: Partial<FeeScheduleRow> = {}): FeeScheduleRow {
  counter += 1;
  return {
    id: `92d92d92-bbbb-4bbb-8bbb-${String(counter).padStart(12, '0')}`,
    stream: 'commission_gift',
    region: null,
    planId: null,
    partnerId: null,
    effectiveDate: '2026-01-01T00:00:00.000Z',
    feeType: 'pct',
    value: 1_000,
    tiers: null,
    currency: 'CAD',
    min: null,
    max: null,
    active: true,
    note: null,
    updatedBy: null,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('FEE_STREAM_CATALOGUE', () => {
  it('names every fee stream, and only fee streams', () => {
    expect(Object.keys(FEE_STREAM_CATALOGUE).toSorted()).toEqual([...FEE_STREAMS].toSorted());
  });

  it('quotes each stream from the requirement its wave is', () => {
    for (const stream of FEE_STREAMS) {
      const { wave, named } = FEE_STREAM_CATALOGUE[stream];
      if (wave === null) {
        expect(named, stream).toBeNull();
        continue;
      }
      const requirement = REVENUE_WAVE_REQUIREMENT[wave];
      const text = requirement === 'MON-2' ? MON_2 : requirement === 'MON-3' ? MON_3 : MON_4;
      // "transaction commissions (gifts)" is MON-2's "transaction commissions
      // (… gifts …)": the head and the parenthesised item must both be there.
      const [head = '', inner] = (named ?? '').split(/ \(|\)$/u);
      expect(text, stream).toContain(head);
      if (inner !== undefined) expect(text, stream).toContain(inner);
    }
  });

  it('files every MON-2 stream the implementation plan seeds as launch, and nothing else', () => {
    expect(LAUNCH_FEE_STREAMS).toEqual([
      'ad_cpc',
      'ad_cpm',
      'page_upgrade',
      'subscription_consumer',
      'subscription_organizer',
      'consumables',
      'ticket_fee',
      'dues_fee',
      'commission_venue_booking',
      'commission_gift',
      'commission_costshare',
      'commission_rps',
      'gift_fee',
    ] satisfies FeeStream[]);
  });

  it('leaves boost unfiled, because no MON line names it (q807)', () => {
    expect(FEE_STREAM_CATALOGUE.boost).toEqual({ wave: null, named: null });
  });
});

describe('feeRowStatesAt', () => {
  it('gives one key one row in force: the latest to take effect', () => {
    const old = row({ effectiveDate: '2026-01-01T00:00:00.000Z' });
    const current = row({ effectiveDate: '2026-06-01T00:00:00.000Z' });
    const next = row({ effectiveDate: '2026-12-01T00:00:00.000Z' });
    const off = row({ active: false, effectiveDate: '2026-07-01T00:00:00.000Z' });
    const states = feeRowStatesAt([old, current, next, off], AT);
    expect(states.get(old.id)).toBe('superseded');
    expect(states.get(current.id)).toBe('in_force');
    expect(states.get(next.id)).toBe('scheduled');
    expect(states.get(off.id)).toBe('inactive');
  });

  it('keeps different keys apart: a region row does not supersede the global one', () => {
    const global = row();
    const ca = row({ region: 'CA', effectiveDate: '2026-06-01T00:00:00.000Z' });
    const plan = row({ region: 'CA', planId: PLAN, effectiveDate: '2026-06-01T00:00:00.000Z' });
    const states = feeRowStatesAt([global, ca, plan], AT);
    expect([...states.values()]).toEqual(['in_force', 'in_force', 'in_force']);
  });

  it('breaks a tie on the instant by the smaller id, as the resolver does', () => {
    const a = row({ id: '92d92d92-cccc-4ccc-8ccc-000000000001' });
    const b = row({ id: '92d92d92-cccc-4ccc-8ccc-000000000002' });
    const states = feeRowStatesAt([b, a], AT);
    expect(states.get(a.id)).toBe('in_force');
    expect(states.get(b.id)).toBe('superseded');
  });
});

describe('revenueStreamsOf', () => {
  it('lists every stream as unpriced on an empty schedule — what a fresh deployment is', () => {
    const read = revenueStreamsOf([], AT);
    expect(RevenueStreamsResponseSchema.parse(read)).toEqual(read);
    expect(read.streams.map((stream) => stream.stream)).toEqual([...FEE_STREAMS]);
    for (const stream of read.streams) {
      expect(stream.status, stream.stream).toBe('unpriced');
      expect(stream.rows).toEqual([]);
      expect(stream.coverage).toEqual({
        global: false,
        regions: [],
        planIds: [],
        partnerIds: [],
        currencies: [],
      });
    }
    expect(read.launch).toEqual({ total: 13, priced: 0, scheduled: 0, unpriced: 13 });
  });

  it('says priced, scheduled and unpriced, with the coverage of the rows in force', () => {
    const ca = row({ stream: 'ticket_fee', region: 'CA' });
    const exemption = row({ stream: 'ticket_fee', region: 'CA', planId: PLAN, value: 0 });
    const later = row({ stream: 'gift_fee', effectiveDate: '2027-01-01T00:00:00.000Z' });
    const dead = row({ stream: 'dues_fee', active: false });
    const read = revenueStreamsOf([ca, exemption, later, dead], AT);
    const byStream = new Map(read.streams.map((stream) => [stream.stream, stream]));

    const ticket = byStream.get('ticket_fee');
    expect(ticket?.status).toBe('priced');
    expect(ticket?.coverage).toEqual({
      global: false,
      regions: ['CA'],
      planIds: [PLAN],
      partnerIds: [],
      currencies: ['CAD'],
    });
    expect(ticket?.rows.map((entry) => entry.dimension).toSorted()).toEqual(['plan', 'region']);

    expect(byStream.get('gift_fee')?.status).toBe('scheduled');
    expect(byStream.get('gift_fee')?.nextChangeAt).toBe('2027-01-01T00:00:00.000Z');
    // A stream whose only row was deactivated is unpriced, and still shows the row.
    expect(byStream.get('dues_fee')?.status).toBe('unpriced');
    expect(byStream.get('dues_fee')?.rows.map((entry) => entry.state)).toEqual(['inactive']);
    expect(read.launch).toEqual({ total: 13, priced: 1, scheduled: 1, unpriced: 11 });
  });

  it('holds its laws over arbitrary schedules', () => {
    const regions = [null, 'CA', 'GB'] as const;
    const plans = [null, PLAN] as const;
    const streams = ['ticket_fee', 'gift_fee', 'boost'] as const satisfies readonly FeeStream[];
    const arbitraryRow = fc.record({
      stream: fc.constantFrom(...streams),
      region: fc.constantFrom(...regions),
      planId: fc.constantFrom(...plans),
      day: fc.integer({ min: 0, max: 540 }),
      active: fc.boolean(),
    });

    fc.assert(
      fc.property(fc.array(arbitraryRow, { maxLength: 25 }), (specs) => {
        const rows = specs.map((spec) =>
          row({
            stream: spec.stream,
            region: spec.region,
            planId: spec.planId,
            active: spec.active,
            effectiveDate: new Date(Date.UTC(2026, 0, 1 + spec.day)).toISOString(),
          }),
        );
        const read = revenueStreamsOf(rows, AT);
        const listed = read.streams.flatMap((stream) =>
          stream.rows.map((entry) => ({ stream: stream.stream, entry })),
        );

        // Every row appears exactly once, under its own stream.
        expect(listed).toHaveLength(rows.length);
        for (const { stream, entry } of listed) expect(entry.row.stream).toBe(stream);

        for (const stream of read.streams) {
          const live = rows.filter(
            (candidate) =>
              candidate.stream === stream.stream &&
              candidate.active &&
              Date.parse(candidate.effectiveDate) <= AT.getTime(),
          );
          // Priced exactly when some active row has taken effect.
          expect(stream.status === 'priced').toBe(live.length > 0);

          // The row in force for a key is the row the resolver picks for a
          // charge that names exactly that key.
          for (const region of regions) {
            for (const planId of plans) {
              const exact = stream.rows.filter(
                (entry) =>
                  entry.state === 'in_force' &&
                  entry.row.region === region &&
                  entry.row.planId === planId,
              );
              expect(exact.length).toBeLessThanOrEqual(1);
              const [winner] = rankFeeCandidates(
                live.filter(
                  (candidate) => candidate.region === region && candidate.planId === planId,
                ),
                {
                  at: AT,
                  ...(region === null ? {} : { region }),
                  ...(planId === null ? {} : { planId }),
                },
              );
              expect(exact[0]?.row.id).toBe(winner?.row.id);
            }
          }
        }
      }),
    );
  });
});
