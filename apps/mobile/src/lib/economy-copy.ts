/**
 * The RPS economy screens' words (P102c · TASK-102c · `RPS-8`).
 *
 * The phone has no message catalogue, so its sentences are the web's English
 * (`apps/web/messages/en.json` → `virtualGoods`), and each closed list the
 * contracts define is worded totally here — a `satisfies Record<…>` makes a
 * new refusal, kind or ledger reason a compile error until it has words.
 * Nothing here decides anything: what an item is to this viewer is
 * `shopEntryOf` in `@jeiger/contracts`.
 */

import type {
  CoinLedgerReason,
  VirtualGoodKind,
  VirtualGoodRarity,
  VirtualGoodsRefusal,
} from '@jeiger/contracts';

import type { Refusal } from './api/refusal';

export const ECONOMY_COPY = {
  cosmeticsOnly:
    'Coins buy cosmetics for Rock-Paper-Scissors and nothing else. They have no cash value, can’t be cashed out and can’t be sent to anybody.',
  closed: 'The shop isn’t open here yet.',
  unreadable: 'This could not be loaded. Try again in a moment.',
  shopTitle: 'Shop',
  inventoryTitle: 'Inventory',
  inventoryIntro:
    'What you own, and what you take into a match. A change shows from your next match.',
  coinsTitle: 'Coins',
  giftTitle: 'Send a gift',
  equipped: 'Equipped',
  owned: 'Owned',
  notForSale: 'Not for sale',
  short: 'You don’t have enough coins for this yet.',
  emote: 'Yours to send in any match.',
  bought: 'Bought. It’s in your inventory.',
  gifted: 'Sent. Your friend owns it now.',
  saved: 'Saved. It shows from your next match.',
  packsHeading: 'Get coins',
  packsUnreadable: 'The coin packs could not be loaded.',
  noPacks: 'No coin packs are on sale where you are.',
  noRefund:
    'Coins can’t be refunded from here. If a payment is refunded, the coins it bought are taken back.',
  historyHeading: 'History',
  historyEmpty: 'No coins have moved yet.',
  older: 'Older',
  friendsOff: 'Gifts go to friends, and friends aren’t available here yet.',
  noFriends: 'Gifts go to friends, and you haven’t added any yet.',
  notGiftable: 'This item can’t be bought as a gift.',
  unknownItem: 'This item isn’t in the shop any more.',
  giftRule: 'Your coins buy the item for your friend. Coins themselves are never sent.',
  chooseFriend: 'Choose a friend to send it to.',
  unnamed: 'A friend',
} as const;

export const KIND_TITLES = {
  arena_theme: 'Arenas',
  skin: 'Skins',
  animation: 'Victory animations',
  emote: 'Emotes',
  badge: 'Badges',
} as const satisfies Record<VirtualGoodKind, string>;

export const RARITY_WORDS = {
  common: 'Common',
  rare: 'Rare',
  epic: 'Epic',
  legendary: 'Legendary',
} as const satisfies Record<VirtualGoodRarity, string>;

export const LEDGER_WORDS = {
  earn: 'Earned in a match',
  purchase: 'Bought',
  spend: 'Spent in the shop',
  refund: 'Given back',
  adjustment: 'Added by JEIGER',
  revoke: 'Taken back after a refund',
} as const satisfies Record<CoinLedgerReason, string>;

export const ECONOMY_REFUSALS = {
  unknown_item: 'This item isn’t in the shop any more.',
  not_for_sale: 'This item isn’t for sale.',
  already_owned: 'Already owned.',
  not_owned: 'You don’t own this item.',
  wrong_slot: 'That item doesn’t go in this slot.',
  insufficient_coins: 'You don’t have enough coins.',
  age: 'The shop is for adults only.',
  age_unknown: 'Add your date of birth to your profile to use the shop.',
  recipient_ineligible: 'This friend can’t receive this gift. Nothing was spent.',
  self_gift: 'A gift has to go to somebody else.',
  compliance: 'This item can’t be sold right now.',
  sku_taken: 'This item can’t be sold right now.',
} as const satisfies Record<VirtualGoodsRefusal, string>;

export const ELIGIBILITY_WORDS = {
  age: 'The shop is for adults only. You can see what is in it, but not buy, gift or equip anything.',
  age_unknown: 'Add your date of birth to your profile to use the shop — it is for adults only.',
} as const;

export const coinsWord = (coins: number): string =>
  coins === 1 ? '1 coin' : `${String(coins)} coins`;

export const balanceSentence = (coins: number): string => `Balance: ${coinsWord(coins)}`;

/**
 * A refused write in words: the economy's own reasons, `can()`'s flag step,
 * a 5xx as "nothing was spent", and anything else the API's own sentence.
 */
export function economyProblemOf(refusal: Refusal): string {
  if (refusal.code in ECONOMY_REFUSALS) {
    return ECONOMY_REFUSALS[refusal.code as VirtualGoodsRefusal];
  }
  if (refusal.code === 'flag') return ECONOMY_COPY.closed;
  if (refusal.code === 'internal_error' || refusal.code === 'service_unavailable') {
    return 'The shop isn’t available right now. Nothing was spent.';
  }
  return refusal.message;
}
