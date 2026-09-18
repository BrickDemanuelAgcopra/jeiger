/**
 * Snooze and Incognito (`DATE-7`; P71 · TASK-071; ADR-079).
 *
 * A snooze is half-open — in force from `snoozedAt` until `snoozeUntil`
 * exclusive, forever when there is no end — and the durations offered are the
 * catalogue's alone. Incognito shows a person only to people they liked;
 * snoozed shows them to nobody, whatever else is true.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  configKey,
  DatingVisibilitySchema,
  isOfferedSnoozeDuration,
  SnoozeInputSchema,
  snoozeActive,
  snoozeEndsAt,
  visibleToViewer,
} from '../src/index.js';

const start = new Date('2026-09-18T10:00:00Z');

describe('snoozeActive and snoozeEndsAt', () => {
  it('ends a timed snooze at its instant exactly', () => {
    const until = snoozeEndsAt(start, 24);
    expect(until?.toISOString()).toBe('2026-09-19T10:00:00.000Z');
    const state = { snoozedAt: start, snoozeUntil: until };
    expect(snoozeActive(state, new Date(until!.getTime() - 1))).toBe(true);
    expect(snoozeActive(state, until!)).toBe(false);
  });

  it('keeps an indefinite snooze forever and an absent one never', () => {
    expect(snoozeEndsAt(start, null)).toBeNull();
    fc.assert(
      fc.property(fc.date({ noInvalidDate: true }), (now) => {
        return (
          snoozeActive({ snoozedAt: start, snoozeUntil: null }, now) &&
          !snoozeActive({ snoozedAt: null, snoozeUntil: null }, now)
        );
      }),
    );
  });
});

describe('the offered durations', () => {
  it('are the shipped §15 four, and only they are accepted', () => {
    const offered = configKey('snooze.durations')?.default as (number | null)[];
    expect(offered).toEqual([24, 72, 168, null]);
    expect(isOfferedSnoozeDuration(72, offered)).toBe(true);
    expect(isOfferedSnoozeDuration(null, offered)).toBe(true);
    expect(isOfferedSnoozeDuration(48, offered)).toBe(false);
  });

  it('parse a snooze request with an optional catalogue status', () => {
    expect(SnoozeInputSchema.parse({ durationHours: null })).toEqual({ durationHours: null });
    expect(SnoozeInputSchema.parse({ durationHours: 24, statusKey: 'travelling' })).toEqual({
      durationHours: 24,
      statusKey: 'travelling',
    });
    expect(SnoozeInputSchema.safeParse({ durationHours: 0 }).success).toBe(false);
    expect(SnoozeInputSchema.safeParse({ durationHours: 24, statusKey: 'Bad Key' }).success).toBe(
      false,
    );
    expect(SnoozeInputSchema.safeParse({}).success).toBe(false);
  });

  it('describe the dater’s own view', () => {
    const view = {
      snooze: { since: start.toISOString(), until: null, statusKey: null },
      incognito: true,
      durations: [24, 72, 168, null],
    };
    expect(DatingVisibilitySchema.parse(view)).toEqual(view);
  });
});

describe('visibleToViewer', () => {
  it('hides a snoozed person from everyone and an incognito one from people they did not like', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (snoozed, incognito, liked) => {
        const visible = visibleToViewer({ snoozed, incognito }, liked);
        if (snoozed) return !visible;
        if (incognito) return visible === liked;
        return visible;
      }),
    );
  });
});
