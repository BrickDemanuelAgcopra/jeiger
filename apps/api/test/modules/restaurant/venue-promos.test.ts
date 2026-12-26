/**
 * TASK-287 acceptance (`BIZ-11`, `EVT-26`; PRD §12 q1498 (9)): a venue makes,
 * stops and restarts its codes; a code is applied to a hold under the rule, by its
 * live uses, and its terms are copied onto the booking.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VENUE_PROMOS_MAX, type VenuePromoWrite } from '@jeiger/contracts';

import {
  VenuePromoRefusedError,
  VenuePromosService,
} from '../../../src/modules/restaurant/venue-promos.service.js';

const NOW = new Date('2027-03-01T10:00:00.000Z');
const ROW = {
  id: 'promo-1',
  code: 'SMASH10',
  kind: 'percent',
  percent_bp: 1000,
  amount_minor: null,
  venue_type_id: null,
  starts_at: null,
  ends_at: null,
  max_uses: null,
  active: true,
  created_at: NOW,
};
const WRITE: VenuePromoWrite = {
  code: ' smash10 ',
  kind: 'percent',
  percentBp: 1000,
  amountMinor: 500,
  venueTypeId: null,
  startsAt: null,
  endsAt: null,
  maxUses: null,
};

function setup() {
  const state = {
    on: true,
    count: [{ n: '0' }] as { n: string }[],
    used: [{ n: '0' }] as { n: string }[],
    rows: [ROW] as object[],
    insertError: undefined as unknown,
  };
  const query = vi.fn(async (sql: string, _params?: readonly unknown[]): Promise<unknown[]> => {
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('INSERT INTO venue_promo_codes')) {
      if (state.insertError !== undefined) throw state.insertError;
      return state.rows;
    }
    if (sql.includes('INSERT INTO venue_booking_promos')) return [];
    if (sql.startsWith('SELECT count(*) AS n FROM venue_promo_codes')) return state.count;
    if (sql.endsWith(' AS n')) return state.used;
    return state.rows;
  });
  const manager = { query };
  const service = new VenuePromosService(
    { query, transaction: async (run: (m: unknown) => unknown) => run(manager) } as never,
    { pricingCurrency: async () => 'PHP' } as never,
    { isOn: async () => state.on } as never,
  );
  const inserted = (table: string) =>
    query.mock.calls.find(([sql]) => sql.includes(`INSERT INTO ${table}`))?.[1];
  return { service, state, query, manager, inserted };
}

let h: ReturnType<typeof setup>;
beforeEach(() => {
  h = setup();
});

describe('the venue’s codes', () => {
  it('lists each with its uses, in the venue’s currency', async () => {
    h.state.rows = [
      { ...ROW, used: '3' },
      {
        ...ROW,
        id: 'promo-2',
        kind: 'amount',
        percent_bp: null,
        amount_minor: '5000',
        venue_type_id: 'type-1',
        starts_at: NOW,
        ends_at: NOW,
        max_uses: 5,
      },
    ];
    const list = await h.service.list('venue-1', NOW);
    expect(list.currency).toBe('PHP');
    expect(list.promos[0]).toMatchObject({
      percentBp: 1000,
      amountMinor: null,
      startsAt: null,
      endsAt: null,
      maxUses: null,
      used: 3,
    });
    expect(list.promos[1]).toMatchObject({
      percentBp: null,
      amountMinor: 5000,
      startsAt: NOW.toISOString(),
      endsAt: NOW.toISOString(),
      maxUses: 5,
      used: 0,
    });
  });

  it('stores one spelling, and only the figure its kind uses', async () => {
    expect(await h.service.create('venue-1', WRITE, 'owner-1')).toMatchObject({ id: 'promo-1' });
    expect(h.inserted('venue_promo_codes')?.slice(0, 5)).toEqual([
      'venue-1',
      'SMASH10',
      'percent',
      1000,
      null,
    ]);
    h = setup();
    await h.service.create('venue-1', { ...WRITE, kind: 'amount' }, null);
    expect(h.inserted('venue_promo_codes')?.slice(2, 5)).toEqual(['amount', null, 500]);
  });

  it('refuses a taken code and one past the most a venue keeps', async () => {
    h.state.insertError = Object.assign(new Error('duplicate key'), { code: '23505' });
    await expect(h.service.create('venue-1', WRITE, null)).rejects.toMatchObject({
      reason: 'code_taken',
    });
    h.state.insertError = undefined;
    h.state.count = [{ n: String(VENUE_PROMOS_MAX) }];
    await expect(h.service.create('venue-1', WRITE, null)).rejects.toMatchObject({
      reason: 'too_many',
    });
  });

  it('passes on a failure that is not a refusal', async () => {
    h.state.insertError = new Error('connection lost');
    await expect(h.service.create('venue-1', WRITE, null)).rejects.toThrow('connection lost');
    h.state.insertError = undefined;
    h.state.count = [];
    h.state.rows = [];
    await expect(h.service.create('venue-1', WRITE, null)).rejects.toThrow('not written');
  });

  it('stops and restarts a code of its own', async () => {
    h.state.rows = [{ ...ROW, active: false }];
    expect(await h.service.setActive('venue-1', 'promo-1', false, NOW)).toMatchObject({
      active: false,
    });
    h.state.rows = [];
    await expect(h.service.setActive('venue-1', 'promo-9', true)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('takes no write while the flag is off', async () => {
    h.state.on = false;
    await expect(h.service.create('venue-1', WRITE, null)).rejects.toMatchObject({ reason: 'off' });
    await expect(h.service.setActive('venue-1', 'promo-1', true)).rejects.toMatchObject({
      reason: 'off',
    });
    expect(h.query).not.toHaveBeenCalled();
  });
});

describe('a code on a hold', () => {
  const apply = () =>
    h.service.applyIn(
      h.manager as never,
      { id: 'booking-1', businessId: 'venue-1' },
      'type-1',
      'smash10',
      NOW,
    );

  it('copies its terms onto the booking', async () => {
    await apply();
    expect(h.inserted('venue_booking_promos')).toEqual([
      'booking-1',
      'promo-1',
      'SMASH10',
      'percent',
      1000,
      null,
    ]);
  });

  it('applies inside its window, to its offer, while uses are left', async () => {
    h.state.rows = [
      {
        ...ROW,
        starts_at: new Date(NOW.getTime() - 1),
        ends_at: new Date(NOW.getTime() + 1),
        venue_type_id: 'type-1',
        max_uses: 2,
      },
    ];
    h.state.used = [{ n: '1' }];
    await apply();
    expect(h.inserted('venue_booking_promos')).toBeDefined();
  });

  it.each([
    ['unknown', undefined],
    ['inactive', { active: false }],
    ['not_started', { starts_at: new Date(NOW.getTime() + 1) }],
    ['ended', { ends_at: NOW }],
    ['other_offer', { venue_type_id: 'type-2' }],
    ['used_up', { max_uses: 1 }],
  ])('is refused as %s, and nothing is copied', async (reason, over) => {
    h.state.rows = over === undefined ? [] : [{ ...ROW, ...over }];
    h.state.used = [{ n: '1' }];
    const refused = await apply().catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(VenuePromoRefusedError);
    expect(refused).toMatchObject({ reason });
    expect(h.inserted('venue_booking_promos')).toBeUndefined();
  });

  it('is refused as inactive while the flag is off', async () => {
    h.state.on = false;
    await expect(apply()).rejects.toMatchObject({ reason: 'inactive' });
  });

  it('is read back from the booking with what it took off', async () => {
    h.state.rows = [{ ...ROW, discount_minor: null }];
    expect(await h.service.forBooking('booking-1')).toEqual({
      code: 'SMASH10',
      kind: 'percent',
      percentBp: 1000,
      amountMinor: null,
      discountMinor: null,
    });
    h.state.rows = [
      { ...ROW, kind: 'amount', percent_bp: null, amount_minor: '500', discount_minor: '450' },
    ];
    expect(await h.service.forBooking('booking-1')).toMatchObject({
      percentBp: null,
      amountMinor: 500,
      discountMinor: 450,
    });
    h.state.rows = [];
    expect(await h.service.forBooking('booking-1')).toBeNull();
  });

  it('records its discount once', async () => {
    await h.service.recordDiscount('booking-1', 450);
    expect(h.query).toHaveBeenCalledWith(expect.stringContaining('discount_minor IS NULL'), [
      'booking-1',
      450,
    ]);
  });
});
