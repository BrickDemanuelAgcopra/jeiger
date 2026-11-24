/**
 * The rain-check forms' readers (TASK-243f, RST-7).
 *
 * Money is read in the venue's currency, places and minutes as whole numbers,
 * dates as the venue's wall clock; a box that cannot be read is named.
 */

import { VenueRainCheckClosureSchema, VenueRainCheckIssueSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  parseRainCheckClosureForm,
  parseRainCheckIssueForm,
  parseRainCheckRedeemForm,
  RAIN_CHECK_CONTROL,
  rainCheckAmountOf,
} from '@/lib/venue-rain-check-form';

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

const BOOKING = '33333333-0000-4000-8000-000000000001';

describe('the rain-check forms (TASK-243f)', () => {
  it('reads a check worth money in the venue’s currency', () => {
    const read = parseRainCheckIssueForm(
      form({
        [RAIN_CHECK_CONTROL.kind]: 'rain_check',
        [RAIN_CHECK_CONTROL.reason]: 'interrupted_round',
        [RAIN_CHECK_CONTROL.unit]: 'value',
        [RAIN_CHECK_CONTROL.amount]: '2500.00',
        [RAIN_CHECK_CONTROL.expires]: '2027-06-30',
        [RAIN_CHECK_CONTROL.restrictions]: 'Weekdays only',
      }),
      'PHP',
      'Asia/Manila',
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(VenueRainCheckIssueSchema.safeParse(read.write).success).toBe(true);
    expect(read.write).toMatchObject({
      unit: 'value',
      amount: 250_000,
      restrictions: 'Weekdays only',
      // 23:59 in Manila (UTC+8).
      expiresAt: '2027-06-30T15:59:00.000Z',
    });
  });

  it('names the box it cannot read', () => {
    const base = {
      [RAIN_CHECK_CONTROL.kind]: 'lost_time',
      [RAIN_CHECK_CONTROL.reason]: 'lane_fault',
      [RAIN_CHECK_CONTROL.unit]: 'minutes',
      [RAIN_CHECK_CONTROL.amount]: '20',
      [RAIN_CHECK_CONTROL.expires]: '2027-06-30',
    };
    expect(parseRainCheckIssueForm(form(base), null, 'UTC').ok).toBe(true);
    const paths = (values: Record<string, string>, currency: string | null = 'PHP') => {
      const read = parseRainCheckIssueForm(form(values), currency, 'UTC');
      return read.ok ? [] : read.fieldErrors.map((error) => error.path);
    };
    expect(paths({ ...base, [RAIN_CHECK_CONTROL.amount]: '2.5' })).toEqual([
      RAIN_CHECK_CONTROL.amount,
    ]);
    expect(paths({ ...base, [RAIN_CHECK_CONTROL.expires]: '' })).toEqual([
      RAIN_CHECK_CONTROL.expires,
    ]);
    // Money with no currency set is named on the amount.
    expect(
      paths(
        { ...base, [RAIN_CHECK_CONTROL.unit]: 'value', [RAIN_CHECK_CONTROL.amount]: '10' },
        null,
      ),
    ).toEqual([RAIN_CHECK_CONTROL.amount]);
    // Minutes are lost time only.
    expect(paths({ ...base, [RAIN_CHECK_CONTROL.kind]: 'rain_check' })).toEqual([
      RAIN_CHECK_CONTROL.unit,
    ]);
  });

  it('reads a closure as one day between two times', () => {
    const read = parseRainCheckClosureForm(
      form({
        [RAIN_CHECK_CONTROL.closureDate]: '2027-06-05',
        [RAIN_CHECK_CONTROL.closureFrom]: '12:00',
        [RAIN_CHECK_CONTROL.closureTo]: '18:00',
        [RAIN_CHECK_CONTROL.reason]: 'weather',
        [RAIN_CHECK_CONTROL.expires]: '2027-12-31',
      }),
      'Asia/Manila',
    );
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(VenueRainCheckClosureSchema.safeParse(read.write).success).toBe(true);
    expect(read.write.from).toBe('2027-06-05T04:00:00.000Z');
    expect(read.write.to).toBe('2027-06-05T10:00:00.000Z');
    const backwards = parseRainCheckClosureForm(
      form({
        [RAIN_CHECK_CONTROL.closureDate]: '2027-06-05',
        [RAIN_CHECK_CONTROL.closureFrom]: '18:00',
        [RAIN_CHECK_CONTROL.closureTo]: '12:00',
        [RAIN_CHECK_CONTROL.reason]: 'weather',
        [RAIN_CHECK_CONTROL.expires]: '2027-12-31',
      }),
      'UTC',
    );
    expect(backwards.ok ? [] : backwards.fieldErrors.map((error) => error.path)).toEqual([
      RAIN_CHECK_CONTROL.closureDate,
    ]);
  });

  it('reads a redemption in the check’s own unit', () => {
    const money = parseRainCheckRedeemForm(
      form({ [RAIN_CHECK_CONTROL.amount]: '600' }),
      BOOKING,
      'value',
      'JPY',
    );
    expect(money.ok && money.write).toEqual({ bookingId: BOOKING, amount: 600 });
    expect(rainCheckAmountOf('3', 'places', null)).toBe(3);
    expect(rainCheckAmountOf('0', 'minutes', null)).toBeNull();
    expect(rainCheckAmountOf('-1', 'value', 'PHP')).toBeNull();
  });
});
