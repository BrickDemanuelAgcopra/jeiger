/**
 * Gift this and wishlist gifting on the phone (P94d · TASK-094d · `HOME-5`,
 * `COL-2`, `PAY-3`).
 *
 * What a device proves: a friend's share link (`jeiger://c/:slug`, the
 * universal link's path) opens their Wishlist with the product **named** and
 * "Gift this" offered, and the tap hands off to the browser and comes back;
 * the two lists read what a paid checkout leaves; and Cancel and refund is
 * confirmed and writes `refunded`.
 *
 * What it cannot: the web checkout itself. The card step is the web's (PRD §12
 * q474, q688), Detox cannot read another app's screen, and there are no Stripe
 * test keys here (q476) — so the gifts are planted as a paid checkout leaves
 * them, and the URL the button opens is `test/p94d-gifts.test.tsx`'s.
 */

import { by, device, element, expect as detoxExpect, waitFor } from 'detox';

import {
  disableFlag,
  enableFlag,
  freshOrganizer,
  giftStatus,
  grantConsumerCapability,
  plantGift,
  revokeConsumerCapability,
  sharedWishlist,
  stackIsReady,
  STACK_REQUIRED,
  type Organizer,
  type SharedWishlist,
} from './support/fixtures';

const TIMEOUT = 30_000;

describe('TASK-094d on the phone — Gift this and wishlist gifting (P94d)', () => {
  let sender: Organizer;
  let owner: Organizer;
  let wishlist: SharedWishlist;
  let sentId = '';
  let receivedId = '';
  let ready = false;

  beforeAll(async () => {
    ready = await stackIsReady();
    if (!ready) return;
    sender = await freshOrganizer('p94dgift-sender');
    owner = await freshOrganizer('p94dgift-owner');
    wishlist = await sharedWishlist(owner);
    // `gift_this` ships off and no plan sells `gift.send` locally.
    await enableFlag('gift_this');
    await grantConsumerCapability('gift.send', true, sender.userId);
    sentId = await plantGift({
      senderId: sender.userId,
      recipientUserId: owner.userId,
      wishlist,
      fromWishlist: true,
    });
    receivedId = await plantGift({
      senderId: owner.userId,
      recipientUserId: sender.userId,
      wishlist,
      fromWishlist: false,
    });

    await device.launchApp({
      delete: true,
      newInstance: true,
      permissions: { notifications: 'YES' },
    });
    await waitFor(element(by.id('login-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await element(by.id('login-email')).replaceText(sender.email);
    await element(by.id('login-password')).replaceText(sender.password);
    await element(by.id('login-submit')).tap();
    await waitFor(element(by.id('home-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  afterAll(async () => {
    if (!ready) return;
    await revokeConsumerCapability('gift.send', sender.userId);
    await disableFlag('gift_this');
  });

  it('opens a friend’s shared Wishlist and offers “Gift this” on the product', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.openURL({ url: `jeiger://c/${wishlist.shareSlug}` });
    await waitFor(element(by.id('shared-collection-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.text(wishlist.productName)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id(`wishlist-gift-${wishlist.itemId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    // The card step is the web's: the tap hands the checkout to the browser.
    // Synchronization off for the hand-off (P89b): Detox would otherwise wait
    // for a backgrounded app to go idle, which it never reports.
    await device.disableSynchronization();
    await element(by.id(`wishlist-gift-${wishlist.itemId}`)).tap();
    await device.launchApp({ newInstance: false });
    await device.enableSynchronization();
    await waitFor(element(by.id('shared-collection-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
  });

  it('lists the gifts both ways, and cancels one for a refund after asking', async () => {
    if (!ready) {
      console.warn(`Skipped\n${STACK_REQUIRED}`);
      return;
    }
    await device.openURL({ url: 'jeiger://gifts' });
    await waitFor(element(by.id('received-gifts-screen')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(element(by.id(`received-gift-${receivedId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);

    await element(by.id('to-sent-gifts')).tap();
    await waitFor(element(by.id(`sent-gift-${sentId}`)))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    // The badge's testID is on its container, not its words: match them in the row.
    const badge = (words: string) =>
      element(by.text(words).withAncestor(by.id(`sent-gift-${sentId}`)));
    await detoxExpect(badge('Ready to redeem')).toBeVisible();

    await element(by.id(`cancel-gift-${sentId}`)).tap();
    // Asked first: nothing is written until the confirmation.
    if ((await giftStatus(sentId)) !== 'active') throw new Error('Cancelled before confirming.');
    await element(by.id(`confirm-cancel-gift-${sentId}`)).tap();

    await waitFor(element(by.id('sent-gifts-notice')))
      .toBeVisible()
      .withTimeout(TIMEOUT);
    await waitFor(badge('Refunded')).toBeVisible().withTimeout(TIMEOUT);
    const stored = await giftStatus(sentId);
    if (stored !== 'refunded')
      throw new Error(`Expected the row refunded, found ${String(stored)}.`);
    await detoxExpect(element(by.id(`cancel-gift-${sentId}`))).not.toExist();
  });
});
