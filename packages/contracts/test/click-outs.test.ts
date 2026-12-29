/**
 * Tracked click-outs — the shapes and the range (TASK-339 · `MON-6`).
 */

import { describe, expect, it } from 'vitest';

import { ClickOutWriteSchema, clickOutRange, clickOutRangeDays } from '../src/click-outs.js';

const TOKEN = '10c10c10-0000-4000-8000-000000000001';

describe('a click-out', () => {
  it('names a kind, a surface and a token — and nothing about who or where to', () => {
    const write = { kind: 'appointment_booking', surface: 'web', token: TOKEN };
    expect(ClickOutWriteSchema.safeParse(write).success).toBe(true);
    for (const extra of [{ userId: TOKEN }, { url: 'https://example.com' }, { at: '2026-12-29' }]) {
      expect(ClickOutWriteSchema.safeParse({ ...write, ...extra }).success).toBe(false);
    }
    expect(ClickOutWriteSchema.safeParse({ ...write, kind: 'order' }).success).toBe(false);
    expect(ClickOutWriteSchema.safeParse({ ...write, token: 'abc' }).success).toBe(false);
  });
});

describe('a summary’s range', () => {
  it('is a whole number of days, thirty when absent or unreadable', () => {
    expect(clickOutRangeDays('7')).toBe(7);
    expect(clickOutRangeDays('366')).toBe(366);
    for (const raw of [undefined, '', '0', '367', '-3', '7.5', 'week', 7]) {
      expect(clickOutRangeDays(raw)).toBe(30);
    }
  });

  it('ends today and counts today as a day', () => {
    const range = clickOutRange(7, new Date('2026-12-29T15:30:00Z'));
    expect(range).toMatchObject({ from: '2026-12-23', to: '2026-12-29' });
    expect(range.start.toISOString()).toBe('2026-12-23T00:00:00.000Z');
    expect(range.until.toISOString()).toBe('2026-12-30T00:00:00.000Z');
    expect(clickOutRange(1, new Date('2026-12-29T00:00:00Z'))).toMatchObject({
      from: '2026-12-29',
      to: '2026-12-29',
    });
  });
});
