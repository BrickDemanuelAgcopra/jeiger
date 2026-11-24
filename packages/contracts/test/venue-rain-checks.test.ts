/**
 * Rain checks (TASK-243f, RST-7): what is left, the state a reader sees, and
 * why a redemption is refused.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  VenueRainCheckIssueSchema,
  venueRainCheckRefusal,
  venueRainCheckRemaining,
  venueRainCheckStatus,
} from '../src/venue-rain-checks.js';

const NOW = new Date('2027-03-01T00:00:00.000Z');
const LATER = new Date('2027-09-01T00:00:00.000Z');
const CHECK = {
  businessId: 'course',
  bookingId: 'first',
  holderUserId: 'organizer',
  remaining: 100,
  expiresAt: LATER,
  void: false,
};
const TARGET = { id: 'second', businessId: 'course', organizerUserId: 'organizer', standing: true };

describe('venue rain checks (TASK-243f)', () => {
  it('never leaves less than nothing, and redemptions add up', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.array(fc.integer({ min: 1, max: 5_000 }), { maxLength: 8 }),
        (amount, spent) => {
          const left = venueRainCheckRemaining(
            amount,
            spent.map((value) => ({ amount: value })),
          );
          const total = spent.reduce((sum, value) => sum + value, 0);
          expect(left).toBe(Math.max(0, amount - total));
        },
      ),
      { seed: 2436 },
    );
  });

  it('reads void before used before expired', () => {
    const at = (over: Partial<Parameters<typeof venueRainCheckStatus>[0]>) =>
      venueRainCheckStatus({ remaining: 5, expiresAt: LATER, void: false, now: NOW, ...over });
    expect(at({})).toBe('open');
    expect(at({ now: LATER })).toBe('expired');
    expect(at({ remaining: 0, now: LATER })).toBe('used');
    expect(at({ void: true, remaining: 0 })).toBe('void');
  });

  it('allows only a later standing booking of the holder at the same venue, within what is left', () => {
    const refusal = (
      over: {
        check?: Partial<typeof CHECK>;
        target?: Partial<typeof TARGET>;
        amount?: number;
      } = {},
    ) =>
      venueRainCheckRefusal({
        check: { ...CHECK, ...over.check },
        target: { ...TARGET, ...over.target },
        amount: over.amount ?? 100,
        now: NOW,
      });
    expect(refusal()).toBeNull();
    expect(refusal({ amount: 101 })).toBe('too_much');
    expect(refusal({ target: { businessId: 'alley' } })).toBe('other_venue');
    expect(refusal({ target: { id: 'first' } })).toBe('same_booking');
    expect(refusal({ target: { organizerUserId: 'stranger' } })).toBe('other_holder');
    expect(refusal({ target: { standing: false } })).toBe('not_standing');
    expect(refusal({ check: { void: true } })).toBe('void');
    expect(refusal({ check: { remaining: 0 } })).toBe('used');
    expect(refusal({ check: { expiresAt: NOW } })).toBe('expired');
  });

  it('keeps minutes for lost time', () => {
    const issue = {
      kind: 'rain_check',
      reason: 'weather',
      unit: 'minutes',
      amount: 30,
      restrictions: null,
      expiresAt: LATER.toISOString(),
    };
    expect(VenueRainCheckIssueSchema.safeParse(issue).success).toBe(false);
    expect(VenueRainCheckIssueSchema.safeParse({ ...issue, kind: 'lost_time' }).success).toBe(true);
  });
});
