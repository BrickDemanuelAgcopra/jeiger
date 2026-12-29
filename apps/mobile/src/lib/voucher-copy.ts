/**
 * The phone's words for a merchant voucher (TASK-338 · `PAY-4`).
 *
 * The phone has no message catalogue, so these are the web's English
 * (`apps/web/messages/en.json` → `vouchers`). The status table is total over
 * the contracts' list, so a status added there is a compile error here rather
 * than a raw enum on a badge (q459). What a deal saves is the contracts' rule
 * (`voucherSavingPercent`), the one the web page applies.
 */

import { formatMoney } from '@jeiger/ui-native';
import {
  voucherSavingPercent,
  type Voucher,
  type VoucherOnSale,
  type VoucherStatus,
} from '@jeiger/contracts';

export const VOUCHER_STATUS_LABEL = {
  pending: 'Payment pending',
  active: 'Ready to use',
  redeemed: 'Used',
  refunded: 'Refunded',
  cancelled: 'Cancelled',
} as const satisfies Record<VoucherStatus, string>;

/**
 * A calendar day, read in UTC so a promotion that ends at midnight UTC is not
 * a day earlier west of Greenwich. The fields are named one by one: Hermes'
 * `dateStyle` support differs by platform.
 */
export function voucherDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

/** "Pay $30.00 for $50.00 of value — 40% off.", or what a gift certificate is worth. */
export function voucherTerms(
  offer: Pick<VoucherOnSale, 'kind' | 'paidMinor' | 'faceMinor' | 'currency'>,
): string {
  const paid = formatMoney(offer.paidMinor, offer.currency);
  if (offer.kind !== 'deal') return `Pay ${paid}; it is worth ${paid}.`;
  const face = formatMoney(offer.faceMinor, offer.currency);
  const saving = voucherSavingPercent(offer.paidMinor, offer.faceMinor);
  return `Pay ${paid} for ${face} of value — ${String(saving)}% off.`;
}

/** When an offer's extra value ends, said before it is bought. */
export function voucherOfferExpiry(
  offer: Pick<VoucherOnSale, 'paidMinor' | 'currency' | 'promoEndsAt'>,
): string {
  if (offer.promoEndsAt === null) return 'What you pay never expires.';
  const paid = formatMoney(offer.paidMinor, offer.currency);
  return `The extra value ends ${voucherDay(offer.promoEndsAt)}. The ${paid} you pay never expires.`;
}

/** "3 left", or "None left". */
export function voucherRemaining(count: number): string {
  return count === 0 ? 'None left' : `${String(count)} left`;
}

/** What is left on a voucher somebody holds: the total, and its two parts. */
export function voucherLeft(voucher: Pick<Voucher, 'balance' | 'currency'>): string {
  const money = (minor: number): string => formatMoney(minor, voucher.currency);
  const { redeemableMinor, paidLeftMinor, promoLeftMinor } = voucher.balance;
  return `${money(redeemableMinor)} left: ${money(paidLeftMinor)} paid value and ${money(promoLeftMinor)} extra value.`;
}

/** When a held voucher's extra value ends, or that it has. */
export function voucherHeldExpiry(voucher: Pick<Voucher, 'balance' | 'promoEndsAt'>): string {
  if (voucher.promoEndsAt === null) return 'It never expires.';
  return voucher.balance.promoExpired
    ? 'The extra value has ended; the paid value never does.'
    : `The extra value ends ${voucherDay(voucher.promoEndsAt)}; the paid value never does.`;
}

/** "2 deals and gift certificates on sale", the listing's link to them. */
export function vouchersOnSaleLabel(count: number): string {
  return count === 1
    ? '1 deal or gift certificate on sale'
    : `${String(count)} deals and gift certificates on sale`;
}
