/**
 * Merchant vouchers on the consumer site (TASK-338 · `PAY-4`).
 */

import { describe, expect, it } from 'vitest';

import { isPublicPath } from '@/lib/routes';
import { MY_VOUCHERS_PATH, businessVouchersHref, savingPercent } from '@/lib/voucher-view';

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
