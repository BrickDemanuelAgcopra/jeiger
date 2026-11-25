/**
 * The quote form's reader (TASK-243e, RST-4, RST-6, RST-7).
 *
 * The rows become the quote the API takes — prices in the venue's currency,
 * dates as its wall clock — an empty row is left out, and a box that cannot be
 * read is named on that box.
 */

import { VenueQuoteWriteSchema } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { parseVenueQuoteForm, QUOTE_CONTROL } from '@/lib/venue-quote-form';

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
}

const OUTING = {
  [QUOTE_CONTROL.lineLabel(0)]: 'Green fees, 18 holes',
  [QUOTE_CONTROL.lineQuantity(0)]: '40',
  [QUOTE_CONTROL.linePrice(0)]: '2500.00',
  [QUOTE_CONTROL.lineLabel(1)]: 'Function room',
  [QUOTE_CONTROL.lineQuantity(1)]: '1',
  [QUOTE_CONTROL.linePrice(1)]: '15000',
  [QUOTE_CONTROL.lineDate(1)]: '2027-06-01',
  [QUOTE_CONTROL.lineFrom(1)]: '13:00',
  [QUOTE_CONTROL.lineTo(1)]: '16:00',
  [QUOTE_CONTROL.deposit]: '30000',
  [QUOTE_CONTROL.stepDays(0)]: '14',
  [QUOTE_CONTROL.stepPercent(0)]: '100',
  [QUOTE_CONTROL.stepDays(1)]: '7',
  [QUOTE_CONTROL.stepPercent(1)]: '50',
  [QUOTE_CONTROL.expires]: '2027-05-15',
};

describe('the quote form (TASK-243e)', () => {
  it('reads the rows into the quote the API takes', () => {
    const read = parseVenueQuoteForm(form(OUTING), 'PHP', 'Asia/Manila');
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(VenueQuoteWriteSchema.safeParse(read.write).success).toBe(true);
    expect(read.write.lines).toEqual([
      {
        label: 'Green fees, 18 holes',
        quantity: 40,
        unitPriceMinor: 250_000,
        startsAt: null,
        endsAt: null,
      },
      {
        label: 'Function room',
        quantity: 1,
        unitPriceMinor: 1_500_000,
        // 13:00 and 16:00 in Manila (UTC+8).
        startsAt: '2027-06-01T05:00:00.000Z',
        endsAt: '2027-06-01T08:00:00.000Z',
      },
    ]);
    expect(read.write.depositMinor).toBe(3_000_000);
    expect(read.write.cancellation).toEqual([
      { daysBefore: 14, refundPercent: 100 },
      { daysBefore: 7, refundPercent: 50 },
    ]);
    expect(read.write.expiresAt).toBe('2027-05-15T15:59:00.000Z');
  });

  it('names the box it cannot read', () => {
    const price = parseVenueQuoteForm(
      form({ ...OUTING, [QUOTE_CONTROL.linePrice(0)]: 'lots' }),
      'PHP',
      'Asia/Manila',
    );
    expect(price.ok ? [] : price.fieldErrors.map((error) => error.path)).toEqual([
      QUOTE_CONTROL.linePrice(0),
    ]);
    const deposit = parseVenueQuoteForm(
      form({ ...OUTING, [QUOTE_CONTROL.deposit]: '999999' }),
      'PHP',
      'Asia/Manila',
    );
    expect(deposit.ok ? [] : deposit.fieldErrors.map((error) => error.path)).toEqual([
      QUOTE_CONTROL.deposit,
    ]);
    const expires = parseVenueQuoteForm(
      form({ ...OUTING, [QUOTE_CONTROL.expires]: '' }),
      'PHP',
      'Asia/Manila',
    );
    expect(expires.ok ? [] : expires.fieldErrors.map((error) => error.path)).toEqual([
      QUOTE_CONTROL.expires,
    ]);
  });
});

describe('a shotgun start on the quote form (TASK-243l)', () => {
  it('reads the round and the groups per starting hole, leaving empty holes out', () => {
    const read = parseVenueQuoteForm(
      form({
        ...OUTING,
        [QUOTE_CONTROL.shotgunHoles]: '18',
        [QUOTE_CONTROL.shotgunGroups(1)]: '2',
        [QUOTE_CONTROL.shotgunGroups(2)]: '0',
        [QUOTE_CONTROL.shotgunGroups(10)]: '1',
      }),
      'PHP',
      'Asia/Manila',
    );
    expect(read.ok ? read.write.shotgun : undefined).toEqual({
      holes: 18,
      starts: [
        { hole: 1, groups: 2 },
        { hole: 10, groups: 1 },
      ],
    });
  });

  it('has none without a round, and names the round when no hole has a group', () => {
    const none = parseVenueQuoteForm(
      form({ ...OUTING, [QUOTE_CONTROL.shotgunGroups(1)]: '2' }),
      'PHP',
      'Asia/Manila',
    );
    expect(none.ok ? none.write.shotgun : undefined).toBeNull();
    const empty = parseVenueQuoteForm(
      form({ ...OUTING, [QUOTE_CONTROL.shotgunHoles]: '9' }),
      'PHP',
      'Asia/Manila',
    );
    expect(empty.ok ? [] : empty.fieldErrors.map((error) => error.path)).toEqual([
      QUOTE_CONTROL.shotgunHoles,
    ]);
    const crowded = parseVenueQuoteForm(
      form({
        ...OUTING,
        [QUOTE_CONTROL.shotgunHoles]: '18',
        [QUOTE_CONTROL.shotgunGroups(4)]: '7',
      }),
      'PHP',
      'Asia/Manila',
    );
    expect(crowded.ok ? [] : crowded.fieldErrors.map((error) => error.path)).toEqual([
      QUOTE_CONTROL.shotgunHoles,
    ]);
  });
});
