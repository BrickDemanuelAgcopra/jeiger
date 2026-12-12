/**
 * TASK-284 (PRD §12 q1498 (1), (4)): several courts at one start make one
 * pick, and starts after midnight sit below a "Next day" row.
 */

import { describe, expect, it } from 'vitest';
import type { VenueCalendarSlot } from '@jeiger/contracts';

import { nextVenuePick, venueDayRows } from '@/components/events/venue-availability-calendar';

const AT = { date: '2026-12-22', time: '19:00' };

describe('nextVenuePick', () => {
  it('adds and removes courts at one start, and starts again at another', () => {
    const one = nextVenuePick(null, AT, 'c1');
    expect(one).toEqual({ ...AT, unitIds: ['c1'] });
    const two = nextVenuePick(one, AT, 'c2');
    expect(two?.unitIds).toEqual(['c1', 'c2']);
    expect(nextVenuePick(two, AT, 'c1')?.unitIds).toEqual(['c2']);
    expect(nextVenuePick(nextVenuePick(two, AT, 'c1'), AT, 'c2')).toBeNull();
    expect(nextVenuePick(two, { ...AT, time: '20:00' }, 'c3')).toEqual({
      date: AT.date,
      time: '20:00',
      unitIds: ['c3'],
    });
  });
});

describe('venueDayRows', () => {
  const slot = (start: string): VenueCalendarSlot => ({
    start,
    end: start,
    state: 'free',
    freeUnitIds: [],
  });

  it('puts one divider before the first start on a later date in the venue’s zone', () => {
    // Manila (UTC+8): 22:00 and 23:00 on the 22nd, then 00:00 and 01:00 on the 23rd.
    const rows = venueDayRows(
      '2026-12-22',
      [
        slot('2026-12-22T14:00:00.000Z'),
        slot('2026-12-22T15:00:00.000Z'),
        slot('2026-12-22T16:00:00.000Z'),
        slot('2026-12-22T17:00:00.000Z'),
      ],
      'Asia/Manila',
    );
    expect(rows.map((row) => (row.kind === 'nextDay' ? `next:${row.date}` : 'slot'))).toEqual([
      'slot',
      'slot',
      'next:2026-12-23',
      'slot',
      'slot',
    ]);
  });

  it('adds no divider to a day that ends before midnight', () => {
    const rows = venueDayRows('2026-12-22', [slot('2026-12-22T02:00:00.000Z')], 'Asia/Manila');
    expect(rows).toHaveLength(1);
  });
});
