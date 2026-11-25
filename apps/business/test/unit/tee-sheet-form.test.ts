/**
 * The tee sheet form's readers (TASK-243c, RST-7).
 *
 * The boxes become the sheet the API takes, prices read in the venue's own
 * currency; a box that cannot be read is named on that box; a block written as
 * the course's wall clock becomes the right instants across a DST change.
 */

import { VenueTeeSheetSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  parseTeeBlockForm,
  parseTeeSheetForm,
  TEE_BLOCK_CONTROL,
  TEE_CONTROL,
} from '@/lib/tee-sheet-form';
import { priceText } from '@/lib/venue-form';

function sheetForm(overrides: Record<string, string | string[] | null> = {}): FormData {
  const values: Record<string, string | string[] | null> = {
    [TEE_CONTROL.firstTee]: '07:00',
    [TEE_CONTROL.lastTee]: '16:00',
    [TEE_CONTROL.intervalMin]: '10',
    [TEE_CONTROL.day]: ['1', '2', '3', '4', '5', '6', '0'],
    [TEE_CONTROL.playersPerTeeTime]: '4',
    [TEE_CONTROL.minPlayers]: '1',
    [TEE_CONTROL.pairing]: 'exclusive_option',
    [TEE_CONTROL.sells(18)]: 'on',
    [TEE_CONTROL.price(18)]: '60.00',
    [TEE_CONTROL.sells(9)]: 'on',
    [TEE_CONTROL.price(9)]: '',
    ...overrides,
  };
  const form = new FormData();
  for (const [name, value] of Object.entries(values)) {
    if (value === null) continue;
    for (const one of Array.isArray(value) ? value : [value]) form.append(name, one);
  }
  return form;
}

describe('the tee sheet form (TASK-243c)', () => {
  it('reads the boxes into the sheet the API takes', () => {
    const read = parseTeeSheetForm(sheetForm(), 'GBP');
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(VenueTeeSheetSchema.safeParse(read.sheet).success).toBe(true);
    expect(read.sheet).toMatchObject({
      firstTee: '07:00',
      intervalMin: 10,
      playersPerTeeTime: 4,
      pairing: 'exclusive_option',
      products: [
        { holes: 9, pricePerPlayerMinor: null },
        { holes: 18, pricePerPlayerMinor: 6000 },
      ],
    });
    expect(read.sheet.days.toSorted()).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('reads a price in the currency’s own exponent, and writes it back the same', () => {
    const yen = parseTeeSheetForm(sheetForm({ [TEE_CONTROL.price(18)]: '8000' }), 'JPY');
    expect(yen.ok && yen.sheet.products.find((p) => p.holes === 18)?.pricePerPlayerMinor).toBe(
      8000,
    );
    expect(priceText(8000, 'JPY')).toBe('8000');
    expect(priceText(6000, 'GBP')).toBe('60.00');
  });

  it('names the box it cannot read', () => {
    const price = parseTeeSheetForm(sheetForm({ [TEE_CONTROL.price(18)]: 'sixty' }), 'GBP');
    expect(price.ok ? [] : price.fieldErrors.map((error) => error.path)).toEqual([
      TEE_CONTROL.price(18),
    ]);
    const days = parseTeeSheetForm(sheetForm({ [TEE_CONTROL.day]: null }), 'GBP');
    expect(days.ok ? [] : days.fieldErrors.map((error) => error.path)).toContain(TEE_CONTROL.day);
    const order = parseTeeSheetForm(sheetForm({ [TEE_CONTROL.lastTee]: '06:00' }), 'GBP');
    expect(order.ok ? [] : order.fieldErrors.map((error) => error.path)).toEqual([
      TEE_CONTROL.lastTee,
    ]);
    const none = parseTeeSheetForm(
      sheetForm({ [TEE_CONTROL.sells(18)]: null, [TEE_CONTROL.sells(9)]: null }),
      'GBP',
    );
    expect(none.ok ? [] : none.fieldErrors.map((error) => error.path)).toEqual([
      TEE_CONTROL.sells(18),
    ]);
  });

  it('refuses a price before the venue states a currency', () => {
    const read = parseTeeSheetForm(sheetForm(), null);
    expect(read.ok ? null : read.fieldErrors[0]?.code).toBe('no_currency');
  });
});

describe('a closed span (TASK-243c)', () => {
  const block = (startDate: string, endDate: string): FormData => {
    const form = new FormData();
    form.set(TEE_BLOCK_CONTROL.startDate, startDate);
    form.set(TEE_BLOCK_CONTROL.startTime, '06:00');
    form.set(TEE_BLOCK_CONTROL.endDate, endDate);
    form.set(TEE_BLOCK_CONTROL.endTime, '14:00');
    form.set(TEE_BLOCK_CONTROL.reason, 'tournament');
    return form;
  };

  it('reads the course’s wall clock as instants, summer and winter', () => {
    const summer = parseTeeBlockForm(block('2026-07-04', '2026-07-04'), 'Europe/London');
    expect(summer.ok && summer.block.startsAt).toBe('2026-07-04T05:00:00.000Z');
    const winter = parseTeeBlockForm(block('2026-12-05', '2026-12-05'), 'Europe/London');
    expect(winter.ok && winter.block).toMatchObject({
      startsAt: '2026-12-05T06:00:00.000Z',
      endsAt: '2026-12-05T14:00:00.000Z',
      reason: 'tournament',
      note: null,
    });
  });

  it('refuses a span that ends before it starts, on the end box', () => {
    const read = parseTeeBlockForm(block('2026-12-05', '2026-12-04'), 'Europe/London');
    expect(read.ok ? [] : read.fieldErrors.map((error) => error.path)).toEqual([
      TEE_BLOCK_CONTROL.endDate,
    ]);
  });
});

describe('the turn (TASK-243j)', () => {
  it('reads the turn: empty is one nine, a number is the minutes to the tenth tee', () => {
    const none = parseTeeSheetForm(sheetForm(), 'GBP');
    expect(none.ok && none.sheet.turnMin).toBeNull();
    const two = parseTeeSheetForm(sheetForm({ [TEE_CONTROL.turnMin]: '130' }), 'GBP');
    expect(two.ok && two.sheet.turnMin).toBe(130);
    const wrong = parseTeeSheetForm(sheetForm({ [TEE_CONTROL.turnMin]: '20' }), 'GBP');
    expect(wrong.ok).toBe(false);
    if (wrong.ok) return;
    expect(wrong.fieldErrors.map((error) => error.path)).toEqual([TEE_CONTROL.turnMin]);
  });
});

describe('two-tee starts (TASK-243k)', () => {
  it('reads the box, and refuses it without a turn on the box itself', () => {
    const on = parseTeeSheetForm(
      sheetForm({ [TEE_CONTROL.turnMin]: '130', [TEE_CONTROL.crossover]: 'on' }),
      'GBP',
    );
    expect(on.ok && on.sheet.crossover).toBe(true);
    const off = parseTeeSheetForm(sheetForm(), 'GBP');
    expect(off.ok && off.sheet.crossover).toBe(false);
    const alone = parseTeeSheetForm(sheetForm({ [TEE_CONTROL.crossover]: 'on' }), 'GBP');
    expect(alone.ok ? [] : alone.fieldErrors.map((error) => error.path)).toEqual([
      TEE_CONTROL.crossover,
    ]);
  });
});
