/**
 * Email & newsletter advertising's pure rules (TASK-106e · `MON-3`). The fill
 * is property-tested over random pages, bookings and histories:
 *
 * - **frequency cap**: nobody receives more units than the cap leaves them
 *   room for in its window, and somebody already at the cap receives none;
 * - **premium suppression**: a premium member receives no unit, in any slot,
 *   and is counted as suppressed in every open slot;
 * - no booking is given more sends than it has left, a unit only ever lands
 *   in its own slot, and one email never carries one advertiser twice;
 * - every recipient is counted exactly once per open slot.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  EmailAdBookingPageSchema,
  EmailAdSlotListSchema,
  EMAIL_AD_BOOKING_MAX_DAYS,
  EMAIL_AD_BOOKING_STATUSES,
  EMAIL_AD_POSITIONS,
  EMAIL_AD_TEMPLATES,
  EmailAdBookingRequestSchema,
  EmailAdFrequencyCapSchema,
  EmailAdSlotPatchSchema,
  EmailAdsVariablesSchema,
  NOTIFICATION_TEMPLATES,
  NO_EMAIL_ADS,
  allocateEmailAds,
  canTransitionEmailBooking,
  emailAdChargeOf,
  emailAdSpanDays,
  emailBookingLiveOn,
  isEmailAdTemplate,
  type EmailAdAllocationBooking,
  type EmailAdAllocationRecipient,
  type EmailAdPosition,
} from '../src/index.js';

const SLOT = '00000000-0000-4000-8000-000000000001';
const CAMPAIGN = '00000000-0000-4000-8000-000000000002';

const position = fc.constantFrom<EmailAdPosition>(...EMAIL_AD_POSITIONS);
const positions = fc.subarray([...EMAIL_AD_POSITIONS]);

const bookings = fc
  .array(
    fc.record({
      position,
      advertiser: fc.integer({ min: 0, max: 3 }),
      remaining: fc.integer({ min: 0, max: 30 }),
      delivered: fc.integer({ min: 0, max: 100 }),
      extra: fc.integer({ min: 0, max: 100 }),
    }),
    { maxLength: 8 },
  )
  .map((rows) =>
    rows.map((row, index): EmailAdAllocationBooking => ({
      id: `b${String(index).padStart(2, '0')}`,
      position: row.position,
      advertiserKey: `a${row.advertiser}`,
      remaining: row.remaining,
      delivered: row.delivered,
      maxSends: row.delivered + row.remaining + row.extra,
    })),
  );

const recipients = fc
  .array(fc.record({ premium: fc.boolean(), recent: fc.integer({ min: 0, max: 6 }) }), {
    maxLength: 40,
  })
  .map((rows) =>
    rows.map((row, index): EmailAdAllocationRecipient => ({ key: `r${index}`, ...row })),
  );

const cap = fc.record({ maxAds: fc.integer({ min: 1, max: 5 }) });

const input = fc.record({ positions, bookings, recipients, cap });

describe('allocateEmailAds', () => {
  it('never gives anybody more units than the frequency cap leaves room for', () => {
    fc.assert(
      fc.property(input, (page) => {
        const { assignments } = allocateEmailAds(page);
        for (const recipient of page.recipients) {
          const given = Object.keys(assignments.get(recipient.key) ?? {}).length;
          expect(given).toBeLessThanOrEqual(Math.max(0, page.cap.maxAds - recipient.recent));
          if (recipient.recent >= page.cap.maxAds) expect(given).toBe(0);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('suppresses a premium member in every open slot and gives them nothing', () => {
    fc.assert(
      fc.property(input, (page) => {
        const { assignments, counts } = allocateEmailAds(page);
        const premium = page.recipients.filter((recipient) => recipient.premium);
        for (const recipient of premium) expect(assignments.has(recipient.key)).toBe(false);
        for (const slot of EMAIL_AD_POSITIONS) {
          if (!page.positions.includes(slot)) continue;
          expect(counts[slot]?.suppressedPremium).toBe(premium.length);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('gives no booking more than it has left, and only in its own slot', () => {
    fc.assert(
      fc.property(input, (page) => {
        const { assignments } = allocateEmailAds(page);
        const given = new Map<string, number>();
        for (const units of assignments.values()) {
          for (const [slot, id] of Object.entries(units)) {
            const booking = page.bookings.find((candidate) => candidate.id === id);
            expect(booking?.position).toBe(slot);
            expect(page.positions).toContain(slot);
            given.set(id, (given.get(id) ?? 0) + 1);
          }
        }
        for (const booking of page.bookings) {
          expect(given.get(booking.id) ?? 0).toBeLessThanOrEqual(booking.remaining);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('never carries one advertiser twice in one email', () => {
    fc.assert(
      fc.property(input, (page) => {
        const { assignments } = allocateEmailAds(page);
        for (const units of assignments.values()) {
          const advertisers = Object.values(units).map(
            (id) => page.bookings.find((booking) => booking.id === id)?.advertiserKey,
          );
          expect(new Set(advertisers).size).toBe(advertisers.length);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('counts every recipient exactly once per open slot', () => {
    fc.assert(
      fc.property(input, (page) => {
        const { assignments, counts } = allocateEmailAds(page);
        for (const slot of EMAIL_AD_POSITIONS) {
          const tally = counts[slot];
          if (!page.positions.includes(slot)) {
            expect(tally).toBeUndefined();
            continue;
          }
          expect(tally).toBeDefined();
          if (tally === undefined) continue;
          expect(tally.considered).toBe(page.recipients.length);
          expect(tally.filled + tally.suppressedPremium + tally.capped + tally.unfilled).toBe(
            tally.considered,
          );
          const filled = [...assignments.values()].filter((units) => units[slot] !== undefined);
          expect(filled.length).toBe(tally.filled);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('fills whenever it may: a free member under the cap with a booking left is never unfilled', () => {
    const result = allocateEmailAds({
      positions: ['top'],
      bookings: [
        { id: 'a', position: 'top', advertiserKey: 'x', remaining: 2, delivered: 0, maxSends: 10 },
      ],
      recipients: [
        { key: 'r1', premium: false, recent: 0 },
        { key: 'r2', premium: true, recent: 0 },
        { key: 'r3', premium: false, recent: 3 },
        { key: 'r4', premium: false, recent: 1 },
        { key: 'r5', premium: false, recent: 0 },
      ],
      cap: { maxAds: 3 },
    });
    expect([...result.assignments.keys()]).toEqual(['r1', 'r4']);
    expect(result.counts.top).toEqual({
      considered: 5,
      filled: 2,
      suppressedPremium: 1,
      capped: 1,
      unfilled: 1,
    });
  });

  it('paces concurrent bookings: the one further behind on its sends goes first', () => {
    const result = allocateEmailAds({
      positions: ['top'],
      bookings: [
        {
          id: 'ahead',
          position: 'top',
          advertiserKey: 'x',
          remaining: 50,
          delivered: 50,
          maxSends: 100,
        },
        {
          id: 'behind',
          position: 'top',
          advertiserKey: 'y',
          remaining: 90,
          delivered: 10,
          maxSends: 100,
        },
      ],
      recipients: Array.from({ length: 50 }, (_, index) => ({
        key: `r${index}`,
        premium: false,
        recent: 0,
      })),
      cap: { maxAds: 1 },
    });
    const given = [...result.assignments.values()].map((units) => units.top);
    // `behind` catches up to 50% first (40 sends), then the two alternate.
    expect(given.slice(0, 40).every((id) => id === 'behind')).toBe(true);
    expect(given.filter((id) => id === 'ahead')).toHaveLength(5);
  });

  it('gives a second slot to another advertiser, and leaves it empty when there is none', () => {
    const result = allocateEmailAds({
      positions: ['top', 'bottom'],
      bookings: [
        { id: 't', position: 'top', advertiserKey: 'x', remaining: 5, delivered: 0, maxSends: 5 },
        {
          id: 'b',
          position: 'bottom',
          advertiserKey: 'x',
          remaining: 5,
          delivered: 0,
          maxSends: 5,
        },
      ],
      recipients: [{ key: 'r', premium: false, recent: 0 }],
      cap: { maxAds: 5 },
    });
    expect(result.assignments.get('r')).toEqual({ top: 't' });
    expect(result.counts.bottom?.unfilled).toBe(1);
  });

  it('is deterministic', () => {
    fc.assert(
      fc.property(input, (page) => {
        expect(allocateEmailAds(page)).toEqual(allocateEmailAds(page));
      }),
      { numRuns: 200 },
    );
  });
});

describe('emailAdChargeOf', () => {
  it('rounds down once, never exceeds the exact price and is monotone', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 1000 }),
        (price, sends, more) => {
          const charge = emailAdChargeOf(price, sends);
          expect(Number.isInteger(charge)).toBe(true);
          expect(charge * 1000).toBeLessThanOrEqual(price * sends);
          expect(price * sends - charge * 1000).toBeLessThan(1000);
          expect(emailAdChargeOf(price, sends + more)).toBeGreaterThanOrEqual(charge);
        },
      ),
      { numRuns: 2000 },
    );
  });

  it('refuses fractions and negatives', () => {
    expect(() => emailAdChargeOf(1.5, 1)).toThrow(RangeError);
    expect(() => emailAdChargeOf(1, -1)).toThrow(RangeError);
    expect(emailAdChargeOf(2500, 1000)).toBe(2500);
    expect(emailAdChargeOf(2500, 999)).toBe(2497);
  });
});

describe('bookings', () => {
  it('moves only by the transition table', () => {
    for (const from of EMAIL_AD_BOOKING_STATUSES) {
      for (const to of EMAIL_AD_BOOKING_STATUSES) {
        const allowed =
          (from === 'in_review' && to !== 'in_review') ||
          (from === 'approved' && to === 'cancelled');
        expect(canTransitionEmailBooking(from, to), `${from} → ${to}`).toBe(allowed);
      }
    }
  });

  it('is live only approved, inside its dates and short of its sends', () => {
    const booking = {
      status: 'approved' as const,
      startsOn: '2026-10-05',
      endsOn: '2026-10-07',
      sends: 10,
      maxSends: 11,
    };
    expect(emailBookingLiveOn(booking, '2026-10-04')).toBe(false);
    expect(emailBookingLiveOn(booking, '2026-10-05')).toBe(true);
    expect(emailBookingLiveOn(booking, '2026-10-07')).toBe(true);
    expect(emailBookingLiveOn(booking, '2026-10-08')).toBe(false);
    expect(emailBookingLiveOn({ ...booking, sends: 11 }, '2026-10-06')).toBe(false);
    expect(emailBookingLiveOn({ ...booking, status: 'in_review' }, '2026-10-06')).toBe(false);
  });

  it('accepts a span of at most the maximum days, ending on or after its start', () => {
    const base = { slotId: SLOT, campaignId: CAMPAIGN, maxSends: 1000 };
    expect(emailAdSpanDays('2026-10-05', '2026-10-05')).toBe(1);
    expect(
      EmailAdBookingRequestSchema.safeParse({
        ...base,
        startsOn: '2026-10-05',
        endsOn: '2026-10-05',
      }).success,
    ).toBe(true);
    expect(
      EmailAdBookingRequestSchema.safeParse({
        ...base,
        startsOn: '2026-10-05',
        endsOn: '2026-10-04',
      }).success,
    ).toBe(false);
    const last = new Date(Date.UTC(2026, 9, 5 + EMAIL_AD_BOOKING_MAX_DAYS - 1))
      .toISOString()
      .slice(0, 10);
    const past = new Date(Date.UTC(2026, 9, 5 + EMAIL_AD_BOOKING_MAX_DAYS))
      .toISOString()
      .slice(0, 10);
    expect(
      EmailAdBookingRequestSchema.safeParse({ ...base, startsOn: '2026-10-05', endsOn: last })
        .success,
    ).toBe(true);
    expect(
      EmailAdBookingRequestSchema.safeParse({ ...base, startsOn: '2026-10-05', endsOn: past })
        .success,
    ).toBe(false);
    expect(
      EmailAdBookingRequestSchema.safeParse({
        ...base,
        maxSends: 999,
        startsOn: '2026-10-05',
        endsOn: '2026-10-05',
      }).success,
    ).toBe(false);
  });

  it('refuses an empty slot patch and a cap outside its bounds', () => {
    expect(EmailAdSlotPatchSchema.safeParse({}).success).toBe(false);
    expect(EmailAdSlotPatchSchema.safeParse({ status: 'open' }).success).toBe(true);
    expect(EmailAdFrequencyCapSchema.safeParse({ maxAds: 0, windowDays: 7 }).success).toBe(false);
    expect(EmailAdFrequencyCapSchema.safeParse({ maxAds: 2, windowDays: 31 }).success).toBe(false);
    expect(EmailAdFrequencyCapSchema.safeParse({ maxAds: 2, windowDays: 7 }).success).toBe(true);
  });
});

describe('the admin list shapes', () => {
  const slot = {
    id: '11111111-1111-4111-8111-111111111111',
    templateKey: 'marketing.campaign',
    position: 'bottom',
    name: 'Footer',
    status: 'open',
    createdAt: '2026-10-01T00:00:00.000Z',
    updatedAt: '2026-10-01T00:00:00.000Z',
  };

  it('reads the slot list and the booking page, and nothing looser', () => {
    expect(EmailAdSlotListSchema.safeParse({ items: [slot] }).success).toBe(true);
    expect(EmailAdSlotListSchema.safeParse([slot]).success).toBe(false);
    expect(EmailAdBookingPageSchema.safeParse({ items: [], total: 0 }).success).toBe(true);
    expect(EmailAdBookingPageSchema.safeParse({ items: [] }).success).toBe(false);
    expect(EmailAdBookingPageSchema.safeParse({ items: [], total: -1 }).success).toBe(false);
    expect(EmailAdBookingPageSchema.safeParse({ items: [], total: 0, extra: 1 }).success).toBe(
      false,
    );
  });
});

describe('templates', () => {
  it('names only catalogued templates that declare the `ads` variable and an email channel', () => {
    for (const key of EMAIL_AD_TEMPLATES) {
      const definition = NOTIFICATION_TEMPLATES.find((template) => template.key === key);
      expect(definition, key).toBeDefined();
      expect(definition?.variables).toContain('ads');
      expect(definition?.channels).toContain('email');
      expect(definition?.transactional).toBe(false);
      expect(isEmailAdTemplate(key)).toBe(true);
    }
    expect(isEmailAdTemplate('account.verification')).toBe(false);
  });

  it('hands a template both positions, shown or not', () => {
    expect(EmailAdsVariablesSchema.parse(NO_EMAIL_ADS)).toEqual({
      top: { shown: false },
      bottom: { shown: false },
    });
    expect(
      EmailAdsVariablesSchema.safeParse({
        top: {
          shown: true,
          headline: 'h',
          body: '',
          cta: 'learn_more',
          url: 'https://jeiger.app/p',
        },
        bottom: { shown: false },
      }).success,
    ).toBe(true);
    expect(EmailAdsVariablesSchema.safeParse({ top: { shown: false } }).success).toBe(false);
  });
});
