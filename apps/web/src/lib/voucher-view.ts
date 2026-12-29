/**
 * Merchant vouchers on the consumer site (TASK-338 · `PAY-4`): the two
 * addresses and the one figure a buyer compares offers by. Pure.
 */

import type { VoucherHold, VoucherStanding } from '@jeiger/contracts';

export const MY_VOUCHERS_PATH = '/vouchers';

export function businessVouchersHref(slug: string): string {
  return `/biz/${encodeURIComponent(slug)}/vouchers`;
}

/**
 * What the wallet says under a voucher beyond its balance (TASK-338): whether
 * it is held, and where a refund request stands. Pure, from the API's own
 * standing read — the page decides nothing about who may ask.
 *
 * - `hold` — the voucher's payment is disputed (`dispute`) or the dispute was
 *   lost (`charged_back`): no code is offered, and a sentence says why.
 * - `ask` — `waiting` while a request is open, `declined` when the newest one
 *   was refused, `none` otherwise. An approved request needs no sentence: the
 *   voucher itself reads refunded.
 * - `mayAsk` — the API's own answer; never true for a held voucher.
 */
export interface VoucherNotice {
  readonly hold: VoucherHold | null;
  readonly ask: 'none' | 'waiting' | 'declined';
  readonly mayAsk: boolean;
}

export function voucherNoticeOf(standing: VoucherStanding | undefined): VoucherNotice {
  // No standing read (an older API, or a read that failed): nothing extra is drawn.
  if (standing === undefined) return { hold: null, ask: 'none', mayAsk: false };
  const status = standing.refundRequest?.status;
  return {
    hold: standing.hold,
    ask: status === 'open' ? 'waiting' : status === 'declined' ? 'declined' : 'none',
    mayAsk: standing.hold === null && standing.mayAskRefund,
  };
}

/** The discount of a deal: the contracts' rule, which the phone applies too. */
export { voucherSavingPercent as savingPercent } from '@jeiger/contracts';
