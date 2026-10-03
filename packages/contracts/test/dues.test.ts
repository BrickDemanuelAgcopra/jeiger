import { describe, expect, it } from 'vitest';

import {
  canTransitionDuesCharge,
  canTransitionMemberDues,
  DUES_CHARGE_STATUSES,
  DUES_CHARGE_TRANSITIONS,
  DUES_ERROR_CODES,
  DUES_TRANSITION_STATUSES,
  DuesHoursSchema,
  duesAnchorDay,
  duesChargeTotal,
  duesMaxAttempts,
  duesNextReminderAt,
  duesPeriodEnd,
  duesRetryAt,
  GroupDuesPlanInputSchema,
  MEMBER_DUES_STATUSES,
  MEMBER_DUES_TRANSITIONS,
  RSVP_ERROR_CODES,
} from '../src/index.js';

const at = (iso: string): Date => new Date(iso);

describe('duesPeriodEnd', () => {
  it('adds calendar months for each interval, keeping the time of day', () => {
    const start = at('2026-01-15T09:30:00.000Z');
    expect(duesPeriodEnd(start, 'month', 15).toISOString()).toBe('2026-02-15T09:30:00.000Z');
    expect(duesPeriodEnd(start, 'quarter', 15).toISOString()).toBe('2026-04-15T09:30:00.000Z');
    expect(duesPeriodEnd(start, 'year', 15).toISOString()).toBe('2027-01-15T09:30:00.000Z');
  });

  it('clamps to a short month and returns to the anchor afterwards, rather than drifting', () => {
    const jan31 = at('2026-01-31T12:00:00.000Z');
    const anchor = duesAnchorDay(jan31);
    const feb = duesPeriodEnd(jan31, 'month', anchor);
    expect(feb.toISOString()).toBe('2026-02-28T12:00:00.000Z');
    const mar = duesPeriodEnd(feb, 'month', anchor);
    expect(mar.toISOString()).toBe('2026-03-31T12:00:00.000Z');
    const apr = duesPeriodEnd(mar, 'month', anchor);
    expect(apr.toISOString()).toBe('2026-04-30T12:00:00.000Z');
  });

  it('lands on 29 February in a leap year', () => {
    expect(duesPeriodEnd(at('2028-01-30T00:00:00.000Z'), 'month', 30).toISOString()).toBe(
      '2028-02-29T00:00:00.000Z',
    );
  });

  it('crosses a year boundary', () => {
    expect(duesPeriodEnd(at('2026-11-30T00:00:00.000Z'), 'quarter', 30).toISOString()).toBe(
      '2027-02-28T00:00:00.000Z',
    );
  });

  it('always moves forward for every anchor and interval', () => {
    for (const interval of ['month', 'quarter', 'year'] as const) {
      for (let day = 1; day <= 31; day += 1) {
        let cursor = at(`2026-01-${String(Math.min(day, 31)).padStart(2, '0')}T00:00:00.000Z`);
        for (let period = 0; period < 30; period += 1) {
          const next = duesPeriodEnd(cursor, interval, day);
          expect(next.getTime()).toBeGreaterThan(cursor.getTime());
          // Never more than the interval's months plus a few days apart.
          expect(next.getTime() - cursor.getTime()).toBeLessThan(
            (interval === 'year' ? 367 : interval === 'quarter' ? 93 : 32) * 86_400_000,
          );
          cursor = next;
        }
      }
    }
  });
});

describe('duesRetryAt', () => {
  const due = at('2026-03-01T00:00:00.000Z');
  const schedule = [24, 72, 168];

  it('offsets every retry from the instant the period fell due', () => {
    expect(duesRetryAt(due, 1, schedule)?.toISOString()).toBe('2026-03-02T00:00:00.000Z');
    expect(duesRetryAt(due, 2, schedule)?.toISOString()).toBe('2026-03-04T00:00:00.000Z');
    expect(duesRetryAt(due, 3, schedule)?.toISOString()).toBe('2026-03-08T00:00:00.000Z');
  });

  it('answers null once the schedule is spent — the period lapses', () => {
    expect(duesRetryAt(due, 4, schedule)).toBeNull();
    expect(duesRetryAt(due, 1, [])).toBeNull();
  });

  it('counts the renewal itself as one attempt', () => {
    expect(duesMaxAttempts(schedule)).toBe(4);
    expect(duesMaxAttempts([])).toBe(1);
  });
});

describe('duesNextReminderAt', () => {
  const due = at('2026-03-10T00:00:00.000Z');

  it('picks the earliest reminder still ahead', () => {
    expect(duesNextReminderAt(due, [24, 72], at('2026-03-01T00:00:00.000Z'))?.toISOString()).toBe(
      '2026-03-07T00:00:00.000Z',
    );
    expect(duesNextReminderAt(due, [24, 72], at('2026-03-07T00:00:00.000Z'))?.toISOString()).toBe(
      '2026-03-09T00:00:00.000Z',
    );
  });

  it('sends nothing once every reminder is behind', () => {
    expect(duesNextReminderAt(due, [24, 72], at('2026-03-09T00:00:00.000Z'))).toBeNull();
    expect(duesNextReminderAt(due, [], at('2026-03-01T00:00:00.000Z'))).toBeNull();
  });
});

describe('the dues machines', () => {
  it('lists a transition for every member status', () => {
    expect(Object.keys(MEMBER_DUES_TRANSITIONS).toSorted()).toEqual(
      [...MEMBER_DUES_STATUSES].toSorted(),
    );
    expect(Object.keys(DUES_CHARGE_TRANSITIONS).toSorted()).toEqual(
      [...DUES_CHARGE_STATUSES].toSorted(),
    );
  });

  it('lets a lapsed member pay or be waived back to active, and nothing leave refunded', () => {
    expect(canTransitionMemberDues('lapsed', 'active')).toBe(true);
    expect(canTransitionMemberDues('past_due', 'lapsed')).toBe(true);
    expect(canTransitionMemberDues('active', 'lapsed')).toBe(false);
    expect(canTransitionMemberDues('cancelled', 'trialing')).toBe(true);
    expect(canTransitionDuesCharge('refunded', 'paid')).toBe(false);
    expect(canTransitionDuesCharge('void', 'paid')).toBe(false);
    expect(canTransitionDuesCharge('waived', 'paid')).toBe(false);
  });

  it('names every status of either subject in the transition log catalogue, once', () => {
    const all = new Set<string>([...MEMBER_DUES_STATUSES, ...DUES_CHARGE_STATUSES]);
    expect(new Set(DUES_TRANSITION_STATUSES)).toEqual(all);
    expect(DUES_TRANSITION_STATUSES.length).toBe(all.size);
  });
});

describe('dues wire rules', () => {
  it('adds the fee on top', () => {
    expect(duesChargeTotal(1_000, 40)).toBe(1_040);
  });

  it('refuses a free or unknown-interval plan and fills the trial', () => {
    expect(
      GroupDuesPlanInputSchema.safeParse({ amountMinor: 0, currency: 'CAD', interval: 'month' })
        .success,
    ).toBe(false);
    expect(
      GroupDuesPlanInputSchema.safeParse({ amountMinor: 500, currency: 'CAD', interval: 'week' })
        .success,
    ).toBe(false);
    expect(
      GroupDuesPlanInputSchema.parse({ amountMinor: 500, currency: 'CAD', interval: 'month' })
        .trialDays,
    ).toBe(0);
  });

  it('wants ascending hours', () => {
    expect(DuesHoursSchema.safeParse([24, 72]).success).toBe(true);
    expect(DuesHoursSchema.safeParse([72, 24]).success).toBe(false);
  });

  it('folds every dues refusal into the rsvp union', () => {
    for (const code of DUES_ERROR_CODES) expect(RSVP_ERROR_CODES).toContain(code);
    expect(new Set(RSVP_ERROR_CODES).size).toBe(RSVP_ERROR_CODES.length);
  });
});
