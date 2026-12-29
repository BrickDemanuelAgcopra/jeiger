/**
 * The counter's words (TASK-312 · `HOME-5`): the dashboard's English
 * (`apps/business`, `gifts` and `redeemGiftAction`), typed over every status.
 */

import type {
  BusinessGift,
  GiftStatus,
  VoucherAtCounter,
  VoucherRedemption,
} from '@jeiger/contracts';
import { formatMoney, type BadgeTone } from '@jeiger/ui-native';

import type { Refusal } from '@/lib/api/refusal';

export const COUNTER_STATUS: Readonly<
  Record<GiftStatus, { readonly label: string; readonly tone: BadgeTone }>
> = {
  pending: { label: 'Awaiting payment', tone: 'neutral' },
  active: { label: 'Ready to redeem', tone: 'success' },
  redeemed: { label: 'Redeemed', tone: 'neutral' },
  expired: { label: 'Expired', tone: 'neutral' },
  refunded: { label: 'Refunded', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  disputed: { label: 'On hold', tone: 'warning' },
  charged_back: { label: 'Charged back', tone: 'danger' },
};

/** Said of a redeemed gift only: nothing is owed for one still to be redeemed. */
export const COUNTER_PAYOUT: Readonly<Record<BusinessGift['payoutStatus'], string>> = {
  none: 'Payout not sent yet',
  pending: 'Payout sending',
  paid: 'Paid out',
  failed: 'Payout retrying',
};

const REFUSED: Readonly<Record<string, string>> = {
  not_found: 'That code isn’t for a gift at this business. Check it with the customer.',
  already_redeemed: 'That gift has already been redeemed.',
  expired: 'That gift has expired and can no longer be redeemed.',
  on_hold: 'That gift is on hold while its payment is reviewed. Don’t hand anything over yet.',
  not_redeemable: 'That gift can no longer be redeemed.',
  // The gift may have been redeemed and only the answer lost.
  network:
    'No answer came back, so the gift may already be redeemed. Check the list below before you try again.',
};

export function redeemRefusal(refusal: Refusal): string {
  return REFUSED[refusal.code] ?? refusal.message;
}

/* ------------------------------------------------ vouchers (TASK-338 · `PAY-4`) */

const VOUCHER_REFUSED: Readonly<Record<string, string>> = {
  not_found: 'That code isn’t for a voucher of this business. Check it with the customer.',
  not_active: 'That voucher can no longer be redeemed.',
  nothing_left: 'Nothing is left on that voucher.',
  over_balance: 'That is more than is left on the voucher. Check the code again.',
  // The amount may have been redeemed and only the answer lost.
  network:
    'No answer came back, so the amount may already be redeemed. Check the code again before you redeem.',
};

export function voucherRefusal(refusal: Refusal): string {
  return VOUCHER_REFUSED[refusal.code] ?? refusal.message;
}

/** What is on a voucher now, in the dashboard's sentence. */
export function voucherAtCounterLeft(voucher: VoucherAtCounter): string {
  const money = (minor: number): string => formatMoney(minor, voucher.currency);
  const { balance } = voucher;
  const left = `${money(balance.redeemableMinor)} left: ${money(balance.paidLeftMinor)} paid value and ${money(balance.promoLeftMinor)} promotional value.`;
  return balance.promoExpired
    ? `${left} Its promotional value has ended; what was paid for it never does.`
    : left;
}

export function voucherRedeemedMessage(redeemed: VoucherRedemption): string {
  const money = (minor: number): string => formatMoney(minor, redeemed.voucher.currency);
  return redeemed.paidOut
    ? `Redeemed ${money(redeemed.amountMinor)}. ${money(redeemed.payoutMinor)} is on its way to you.`
    : `Redeemed ${money(redeemed.amountMinor)}. Your payout of ${money(redeemed.payoutMinor)} has not gone out yet and will be sent again.`;
}
