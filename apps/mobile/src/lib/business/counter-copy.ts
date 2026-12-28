/**
 * The counter's words (TASK-312 · `HOME-5`): the dashboard's English
 * (`apps/business`, `gifts` and `redeemGiftAction`), typed over every status.
 */

import type { BusinessGift, GiftStatus } from '@jeiger/contracts';
import type { BadgeTone } from '@jeiger/ui-native';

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
