/**
 * Reading the voucher offer form (TASK-338 · `PAY-4`).
 */

import { VOUCHER_OFFER_STATUSES, canTransitionVoucherOffer } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import {
  VOUCHER_OFFER_MOVES,
  VOUCHER_OFFER_MOVE_TARGET,
  readVoucherOfferForm,
} from '@/lib/voucher-offer-form';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.append(name, value);
  return data;
}

const DEAL = {
  kind: 'deal',
  title: ' $50 for $30 ',
  paid: '30',
  face: '50.00',
  currency: 'usd',
  promoEnds: '2027-03-31',
  quantityCap: '',
  finePrint: 'One per table.',
};

describe('the offer form', () => {
  it('reads a deal in minor units, ending at the close of the day chosen', () => {
    expect(readVoucherOfferForm(form(DEAL))).toEqual({
      ok: true,
      offer: {
        kind: 'deal',
        title: '$50 for $30',
        finePrint: 'One per table.',
        paidMinor: 3000,
        faceMinor: 5000,
        currency: 'USD',
        promoEndsAt: '2027-03-31T23:59:59.000Z',
        quantityCap: null,
      },
    });
  });

  it('reads a gift certificate as worth what it costs, ignoring the deal’s boxes', () => {
    const read = readVoucherOfferForm(
      form({ ...DEAL, kind: 'gift_certificate', face: '999', quantityCap: '25' }),
    );
    expect(read.ok && read.offer).toMatchObject({
      kind: 'gift_certificate',
      paidMinor: 3000,
      faceMinor: 3000,
      promoEndsAt: null,
      quantityCap: 25,
    });
  });

  it('names each box that cannot be read', () => {
    const read = readVoucherOfferForm(
      form({ ...DEAL, paid: 'thirty', face: '', promoEnds: 'soon', quantityCap: '0' }),
    );
    expect(read.ok ? [] : read.fieldErrors.map((error) => error.path)).toEqual([
      'paidMinor',
      'faceMinor',
      'promoEndsAt',
      'quantityCap',
    ]);
    const noKind = readVoucherOfferForm(form({ ...DEAL, kind: 'coupon' }));
    expect(noKind.ok ? [] : noKind.fieldErrors.map((error) => error.path)).toEqual(['kind']);
    const noTitle = readVoucherOfferForm(form({ ...DEAL, title: '  ' }));
    expect(noTitle.ok ? [] : noTitle.fieldErrors.map((error) => error.path)).toEqual(['title']);
  });
});

describe('the buttons on an offer', () => {
  it('are exactly the moves a merchant may make from each status', () => {
    for (const status of VOUCHER_OFFER_STATUSES) {
      const offered = VOUCHER_OFFER_MOVES[status].map((move) => VOUCHER_OFFER_MOVE_TARGET[move]);
      const allowed = VOUCHER_OFFER_STATUSES.filter((to) =>
        canTransitionVoucherOffer(status, to, 'merchant'),
      );
      expect(offered.toSorted(), status).toEqual(allowed.toSorted());
    }
  });
});
