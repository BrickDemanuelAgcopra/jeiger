/**
 * Merchant vouchers on the consumer site (TASK-338 · `PAY-4`).
 */

import type { VoucherStanding } from '@jeiger/contracts';
import { describe, expect, it } from 'vitest';

import { isPublicPath } from '@/lib/routes';
import {
  MY_VOUCHERS_PATH,
  businessVouchersHref,
  savingPercent,
  voucherNoticeOf,
} from '@/lib/voucher-view';

describe('a deal’s saving', () => {
  it('is the discount in whole percent, rounded down, and nothing for a gift certificate', () => {
    expect(savingPercent(3000, 5000)).toBe(40);
    expect(savingPercent(3333, 5000)).toBe(33);
    expect(savingPercent(5000, 5000)).toBe(0);
    expect(savingPercent(6000, 5000)).toBe(0);
    expect(savingPercent(100, 0)).toBe(0);
  });
});

describe('the addresses', () => {
  it('a listing’s offers are open to a visitor; a person’s own vouchers are not', () => {
    expect(businessVouchersHref('luigis')).toBe('/biz/luigis/vouchers');
    expect(isPublicPath(businessVouchersHref('luigis'))).toBe(true);
    expect(isPublicPath(MY_VOUCHERS_PATH)).toBe(false);
  });
});

describe('what the wallet says under a voucher', () => {
  const standing = (over: Partial<VoucherStanding> = {}): VoucherStanding => ({
    voucherId: '11111111-1111-4111-8111-111111111111',
    hold: null,
    refundRequest: null,
    mayAskRefund: false,
    refundableMinor: 3000,
    ...over,
  });
  const request = (status: 'open' | 'approved' | 'declined') => ({
    id: '22222222-2222-4222-8222-222222222222',
    status,
    amountMinor: 3000,
    decisionNote: null,
    createdAt: '2026-12-29T12:00:00.000Z',
    decidedAt: status === 'open' ? null : '2026-12-30T12:00:00.000Z',
  });

  it('is nothing extra with no standing read, and the API’s own answer with one', () => {
    expect(voucherNoticeOf(undefined)).toEqual({ hold: null, ask: 'none', mayAsk: false });
    expect(voucherNoticeOf(standing())).toEqual({ hold: null, ask: 'none', mayAsk: false });
    expect(voucherNoticeOf(standing({ mayAskRefund: true })).mayAsk).toBe(true);
  });

  it('never offers a refund request on a held voucher, whatever else the read says', () => {
    expect(voucherNoticeOf(standing({ hold: 'dispute', mayAskRefund: true }))).toEqual({
      hold: 'dispute',
      ask: 'none',
      mayAsk: false,
    });
    expect(voucherNoticeOf(standing({ hold: 'charged_back' })).hold).toBe('charged_back');
  });

  it('says where a request stands: waiting, declined, or nothing once approved', () => {
    expect(voucherNoticeOf(standing({ refundRequest: request('open') })).ask).toBe('waiting');
    expect(
      voucherNoticeOf(standing({ refundRequest: request('declined'), mayAskRefund: true })),
    ).toEqual({ hold: null, ask: 'declined', mayAsk: true });
    expect(voucherNoticeOf(standing({ refundRequest: request('approved') })).ask).toBe('none');
  });
});
