/**
 * TASK-165 — `packages/config/testing/clock-shift.js` moves `Date` by
 * `JEIGER_CLOCK_SHIFT_DAYS`, or to `JEIGER_CLOCK_AT`, and nothing else.
 * `performance` is not shifted, so it is the real clock to measure against.
 */

import { describe, expect, it } from 'vitest';

const days = Number(process.env['JEIGER_CLOCK_SHIFT_DAYS'] ?? '0');
const at = process.env['JEIGER_CLOCK_AT'];
const real = (): number => performance.timeOrigin + performance.now();

describe('the clock-shift setup', () => {
  it.skipIf(at !== undefined && at !== '')(
    'moves Date.now() and new Date() by the configured days, and only those',
    () => {
      const expected = days * 86_400_000;
      expect(Math.abs(Date.now() - real() - expected)).toBeLessThan(5_000);
      expect(Math.abs(new Date().getTime() - real() - expected)).toBeLessThan(5_000);
      // A date the test names is the date it names.
      expect(new Date('2026-09-24T12:00:00.000Z').toISOString()).toBe('2026-09-24T12:00:00.000Z');
      expect(new Date(0).getTime()).toBe(0);
      expect(Date.UTC(2026, 0, 1)).toBe(1_767_225_600_000);
    },
  );

  it.runIf(at !== undefined && at !== '')('starts at JEIGER_CLOCK_AT (plus the days)', () => {
    const expected = Date.parse(at ?? '') + days * 86_400_000;
    expect(Math.abs(Date.now() - expected)).toBeLessThan(60_000);
  });

  it('keeps ticking', async () => {
    const before = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(Date.now()).toBeGreaterThan(before);
  });

  it('is still a Date', () => {
    expect(new Date()).toBeInstanceOf(Date);
    expect(Object.prototype.toString.call(new Date())).toBe('[object Date]');
  });
});
