/**
 * The phone's words for a gift (P94d · TASK-094d). The phone has no message
 * catalogue, so these are the web's English (`apps/web` `gifts.status`,
 * `gifts.received.closed`), typed over every status so a status the contracts
 * add is a compile error here rather than a raw enum on a badge (q459).
 */

import type { GiftStatus } from '@jeiger/contracts';

/** A badge, for either side of a gift. */
export const GIFT_STATUS_LABEL: Readonly<Record<GiftStatus, string>> = {
  pending: 'Awaiting payment',
  active: 'Ready to redeem',
  redeemed: 'Redeemed',
  expired: 'Expired',
  refunded: 'Refunded',
  cancelled: 'Cancelled',
  disputed: 'On hold',
  charged_back: 'Unavailable',
};

/** What the recipient is told about a gift they can no longer redeem. */
export const RECEIVED_CLOSED: Readonly<Record<Exclude<GiftStatus, 'active'>, string>> = {
  redeemed: 'This gift has been redeemed. Enjoy!',
  expired: 'This gift expired before it was redeemed.',
  refunded: 'This gift was cancelled by the sender.',
  disputed: 'This gift is on hold while a payment is reviewed.',
  charged_back: 'This gift is no longer available.',
  pending: 'This gift isn’t ready yet.',
  cancelled: 'This gift was never completed.',
};
