/**
 * The fee decision form as the request the API takes (TASK-330 · `RST-8`).
 */

import {
  RESERVATION_FEE_REFUND_REFUSALS,
  RESERVATION_FEE_REFUND_STATUSES,
  ReservationFeeDecisionWriteSchema,
  ReservationFeeRefundWriteSchema,
} from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  FEE_OUTCOMES,
  currencyDecimals,
  feeOutcomeOf,
  minorFromBox,
  readFeeDecisionForm,
  readFeeRefundForm,
  reservationFeePath,
} from '@/lib/reservation-fee-form';
import en from '../../messages/en.json';
import es from '../../messages/es.json';

const FEE = { dueMinor: 2_500, currency: 'GBP' };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

/** Every leaf key of a message block, dotted and sorted. */
function keys(value: object): string[] {
  return Object.entries(value)
    .flatMap(([key, child]) =>
      typeof child === 'object' && child !== null
        ? keys(child as object).map((inner) => `${key}.${inner}`)
        : [key],
    )
    .toSorted();
}

describe('an amount typed in the fee’s own currency', () => {
  it('is read with the currency’s decimals', () => {
    expect(currencyDecimals('GBP')).toBe(2);
    expect(currencyDecimals('JPY')).toBe(0);
    expect(currencyDecimals('KWD')).toBe(3);
    expect(minorFromBox('12.50', 'GBP')).toBe(1_250);
    expect(minorFromBox('12,5', 'GBP')).toBe(1_250);
    expect(minorFromBox('12', 'GBP')).toBe(1_200);
    expect(minorFromBox('1500', 'JPY')).toBe(1_500);
    expect(minorFromBox('1.250', 'KWD')).toBe(1_250);
  });

  it('refuses what is not a plain positive amount, or has more decimals than the currency', () => {
    for (const bad of ['', '0', '0.00', '-5', '12.505', '1e3', 'ten', '12.5.0', '£12']) {
      expect(minorFromBox(bad, 'GBP')).toBeNull();
    }
    expect(minorFromBox('15.5', 'JPY')).toBeNull();
  });
});

describe('a charge', () => {
  it('is the whole fee with an empty amount box, and part of it with less', () => {
    const whole = readFeeDecisionForm(form({ reason: 'No call, no show.' }), 'charge', FEE);
    expect(whole).toEqual({ ok: true, input: { decision: 'charge', reason: 'No call, no show.' } });

    const part = readFeeDecisionForm(
      form({ reason: ' Half, as agreed. ', amount: '12.50' }),
      'charge',
      FEE,
    );
    expect(part).toEqual({
      ok: true,
      input: { decision: 'charge', reason: 'Half, as agreed.', amountMinor: 1_250 },
    });
    // What it builds is what the API's body schema takes.
    expect(part.ok && ReservationFeeDecisionWriteSchema.safeParse(part.input).success).toBe(true);
    expect(whole.ok && ReservationFeeDecisionWriteSchema.safeParse(whole.input).success).toBe(true);
  });

  it('is refused above what the policy fixed, for an unreadable amount, and with no reason', () => {
    const paths = (fields: Record<string, string>): string[] => {
      const read = readFeeDecisionForm(form(fields), 'charge', FEE);
      return read.ok ? [] : read.fieldErrors.map((error) => `${error.path}:${error.code}`);
    };
    expect(paths({ reason: 'No show.', amount: '25.01' })).toEqual(['amount:too_much']);
    expect(paths({ reason: 'No show.', amount: 'lots' })).toEqual(['amount:invalid']);
    expect(paths({ reason: ' ' })).toEqual(['reason:required']);
    expect(paths({ reason: 'x'.repeat(501) })).toEqual(['reason:too_long']);
    expect(paths({ reason: 'No show.', amount: '25.00' })).toEqual([]);
  });
});

describe('a waiver', () => {
  it('names no amount, whatever was left in the box, and still needs a reason', () => {
    expect(
      readFeeDecisionForm(form({ reason: 'Flight cancelled.', amount: '25.00' }), 'waive', FEE),
    ).toEqual({ ok: true, input: { decision: 'waive', reason: 'Flight cancelled.' } });
    const blank = readFeeDecisionForm(form({ reason: '' }), 'waive', FEE);
    expect(blank.ok).toBe(false);
  });
});

describe('a refund', () => {
  it('is a reason and nothing else: the whole charge, whatever else the form carries', () => {
    const read = readFeeRefundForm(
      form({ reason: ' Charged by mistake. ', amount: '1.00', amountMinor: '100' }),
    );
    expect(read).toEqual({ ok: true, input: { reason: 'Charged by mistake.' } });
    // What it builds is what the API's body schema takes.
    expect(read.ok && ReservationFeeRefundWriteSchema.safeParse(read.input).success).toBe(true);
  });

  it('needs a reason of a few words, and not an essay', () => {
    const codes = (reason: string): string[] => {
      const read = readFeeRefundForm(form({ reason }));
      return read.ok ? [] : read.fieldErrors.map((error) => `${error.path}:${error.code}`);
    };
    expect(codes('')).toEqual(['reason:required']);
    expect(codes(' x ')).toEqual(['reason:required']);
    expect(codes('x'.repeat(501))).toEqual(['reason:too_long']);
    expect(codes('x'.repeat(500))).toEqual([]);
  });

  it('words every refund status and refusal the API can answer', () => {
    expect(Object.keys(en.reservations.fee.refund.statuses).toSorted()).toEqual(
      [...RESERVATION_FEE_REFUND_STATUSES].toSorted(),
    );
    expect(Object.keys(en.reservations.fee.refund.refusals).toSorted()).toEqual(
      [...RESERVATION_FEE_REFUND_REFUSALS].toSorted(),
    );
  });
});

describe('the fee page', () => {
  it('is a state of the Reservations book, and reads its outcome through a closed list', () => {
    // Not a route of its own: the section's tabs are a catalogue its routes are held to.
    expect(reservationFeePath('b1', 'r1')).toBe('/b/b1/reservations?fee=r1');
    expect(reservationFeePath('b1', 'r1', 'waived')).toBe(
      '/b/b1/reservations?fee=r1&feeDone=waived',
    );
    for (const outcome of FEE_OUTCOMES) expect(feeOutcomeOf(outcome)).toBe(outcome);
    expect(reservationFeePath('b1', 'r1', 'refunded')).toBe(
      '/b/b1/reservations?fee=r1&feeDone=refunded',
    );
    expect(feeOutcomeOf('reversed')).toBeUndefined();
    expect(feeOutcomeOf(['charged'])).toBeUndefined();
  });

  it('words every outcome, status and refusal the API can answer, in both languages', () => {
    expect(keys(es.reservations.fee)).toEqual(keys(en.reservations.fee));
    expect(Object.keys(en.reservations.fee.done).toSorted()).toEqual([...FEE_OUTCOMES].toSorted());
    expect(Object.keys(en.reservations.fee.statuses).toSorted()).toEqual(
      ['succeeded', 'pending', 'failed', 'waived'].toSorted(),
    );
    expect(Object.keys(en.reservations.fee.refusals).toSorted()).toEqual(
      [
        'nothing_due',
        'not_open',
        'window_closed',
        'already_decided',
        'too_much',
        'no_card',
        'not_priced',
        'venue_not_payable',
      ].toSorted(),
    );
  });
});
