/**
 * The English copy for the gift family (`HOME-5`, `COL-2`; PDD §12 `gift.received`,
 * `gift.redeemed`, `wishlist.item_gifted`; P76 · TASK-076a).
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.**
 *
 * ## The code goes where only the recipient reads it
 *
 * Email and SMS carry the redeem code, because a recipient addressed by an
 * address or a number has no account to open. Push and inbox **never** do: an
 * inbox row is kept, rendered on a shared screen and read back by support, and
 * a push preview is on a lock screen. They link to `/gifts/received/:giftId`,
 * where the signed-in recipient issues a fresh code (which retires the one in
 * the email — the page says so). The email wraps the code in `{{#if}}`: a
 * `{ userId }` recipient is triggered with an empty code (q247), and an email
 * that said "your code is ." would be the failure strict mode exists to stop.
 *
 * ## Days, never a date
 *
 * The engine does not know the recipient's zone (P60's rule for minutes); "it
 * expires in 90 days" is true wherever it is read.
 */

import { RECEIVED_GIFTS_PATH, SENT_GIFTS_PATH } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';

// The paths the web and the phone both serve (P94d: `gift-surfaces.ts`).
const RECEIVED_LINK = `${RECEIVED_GIFTS_PATH}/{{giftId}}`;
const SENT_LINK = SENT_GIFTS_PATH;

function giftEmail(inner: string, button: string): string {
  return `<mjml>
  <mj-head>
    <mj-title>{{subject}}</mj-title>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="15px" line-height="24px" color="#1f2933" />
    </mj-attributes>
  </mj-head>
  <mj-body background-color="#f5f6f8">
    <mj-section background-color="#ffffff" padding="24px">
      <mj-column>
${inner}
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${button}</mj-button>
      </mj-column>
    </mj-section>
    <mj-section padding="0 24px 24px">
      <mj-column>
        <mj-text font-size="12px" color="#7b8794">You are receiving this because somebody sent you a gift on {{siteName}}. Never share your code with anyone but the business redeeming it.</mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const CODE_BLOCK = `        {{#if redeemCode}}<mj-text>Show this code at {{businessName}} to redeem it:</mj-text>
        <mj-text font-size="24px" font-weight="bold" letter-spacing="2px" align="center">{{redeemCode}}</mj-text>{{/if}}
        <mj-text>It expires in {{expiresInDays}} days.</mj-text>`;

function receivedCopy(lead: string): Readonly<Record<string, AccountCopy>> {
  return {
    email: {
      subject: `${lead}: {{productName}}`,
      body: giftEmail(
        `        <mj-text>{{senderName}} sent you {{productName}} from {{businessName}}.</mj-text>
${CODE_BLOCK}`,
        'See your gift',
      ),
      deepLinkTpl: RECEIVED_LINK,
    },
    sms: {
      body: '{{siteName}}: {{senderName}} sent you {{productName}} from {{businessName}}. Your code: {{redeemCode}} (expires in {{expiresInDays}} days). Share it only with the business.',
      deepLinkTpl: RECEIVED_LINK,
    },
    push: {
      subject: lead,
      body: '{{senderName}} sent you {{productName}}.',
      deepLinkTpl: RECEIVED_LINK,
    },
    inbox: {
      subject: `${lead}: {{productName}}`,
      body: '{{senderName}} sent you {{productName}} from {{businessName}}. Open it to see your redeem code. It expires in {{expiresInDays}} days.',
      deepLinkTpl: RECEIVED_LINK,
    },
  };
}

const wishlist = receivedCopy('Someone gifted you an item from your wishlist');

export const GIFT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'new.gift_received': receivedCopy('You have a gift'),
  'new.gift_redeemed': {
    email: {
      subject: 'Your gift was redeemed: {{productName}}',
      body: giftEmail(
        `        <mj-text>The {{productName}} you gave was redeemed at {{businessName}}.</mj-text>`,
        'See your gifts',
      ),
      deepLinkTpl: SENT_LINK,
    },
    inbox: {
      subject: 'Your gift was redeemed',
      body: 'The {{productName}} you gave was redeemed at {{businessName}}.',
      deepLinkTpl: SENT_LINK,
    },
  },
  // The wishlist family has no SMS: its recipient is always an account.
  'new.wishlist_item_gifted': {
    email: wishlist['email'] as AccountCopy,
    push: {
      subject: 'Someone gifted you a wishlist item',
      body: '{{senderName}} gifted you {{productName}} from your wishlist.',
      deepLinkTpl: RECEIVED_LINK,
    },
    inbox: wishlist['inbox'] as AccountCopy,
  },
};
