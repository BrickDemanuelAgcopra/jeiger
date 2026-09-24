/**
 * The English copy for the three ticket notices P86b fires from `modules/rsvp`
 * (`RSVP-4`; feature map §14 row 5, §28 row 4, §32 Events):
 *
 * - `events.ticket_purchased` — the money arrived and the places are yours;
 * - `events.ticket_refunded` — it went back, and so did the places;
 * - `events.ticket_payout_sent` — the event's takings were transferred.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires
 * the trigger.**
 *
 * Three things are deliberate.
 *
 * **No code, and no link carrying one.** A ticket's QR is P86a's rotating
 * bearer credential, minted on the ticket page when the holder asks for it
 * (ADR-054, ADR-103 §6). A receipt that carried one would put a credential in a
 * mailbox and in an `inbox_items` row, and forwarding the mail would forward
 * the ticket.
 *
 * **Money is a number and an ISO code**, never a localised amount: the engine
 * does not know the recipient's locale, which is the reason the waitlist copy
 * says minutes rather than a clock time.
 *
 * **The deep link is a path with the id in it** (`EVENT_DEEP_LINK_TEMPLATE`).
 * A variable holding a whole URL is what `DeepLinkTemplateSchema` reads as no
 * link at all (PRD §12 q541). The payout notice's `moneyUrl` is a variable the
 * body names, not its deep link, because §40 gives the organizer Money page no
 * template of its own.
 */

import { EVENT_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';

function emailLayout(inner: string, footer: string): string {
  return `<mjml>
  <mj-head>
    <mj-title>{{subject}}</mj-title>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="15px" line-height="24px" color="#1f2933" />
    </mj-attributes>
  </mj-head>
  <mj-body background-color="#f4f5f7">
    <mj-section padding="24px 0 8px">
      <mj-column>
        <mj-text align="center" font-size="20px" font-weight="700">{{siteName}}</mj-text>
      </mj-column>
    </mj-section>
    <mj-section background-color="#ffffff" border-radius="12px" padding="24px">
      <mj-column>
${inner}
      </mj-column>
    </mj-section>
    <mj-section padding="8px 0 24px">
      <mj-column>
        <mj-text align="center" font-size="12px" color="#7b8794">
          ${footer}
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const BUYER_FOOTER = 'You are receiving this because you bought tickets on {{siteName}}.';
const ORGANIZER_FOOTER = 'You are receiving this because you organize an event on {{siteName}}.';

const button = (label: string): string =>
  `        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${label}</mj-button>`;

export const RSVP_TICKET_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.ticket_purchased': {
    email: {
      subject: 'Your tickets for {{eventTitle}}',
      body: emailLayout(
        `        <mj-text>You have <strong>{{quantity}}</strong> ticket(s) for <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>The event starts {{startsAt}}. You paid {{total}}.</mj-text>
        <mj-text>Show the QR code on the event page when you arrive — open it on your own device, because each one is only good until the next time you look at it.</mj-text>
${button('See your tickets')}`,
        BUYER_FOOTER,
      ),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Your tickets are confirmed',
      body: '{{eventTitle}}: {{quantity}} ticket(s), {{total}}.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your tickets for {{eventTitle}}',
      body: '{{quantity}} ticket(s), {{total}}. Open the event to show your QR code at the door.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
  'events.ticket_refunded': {
    email: {
      subject: 'Your tickets for {{eventTitle}} were refunded',
      body: emailLayout(
        `        <mj-text>{{reason}}</mj-text>
        <mj-text>We have returned <strong>{{amount}}</strong> to the card you paid with. It can take a few days to appear on your statement.</mj-text>
        <mj-text>Your places at {{eventTitle}} have been released, so you are no longer on the attendee list.</mj-text>
${button('See the event')}`,
        BUYER_FOOTER,
      ),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Your tickets were refunded',
      body: '{{eventTitle}}: {{amount}} is on its way back to your card.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your tickets for {{eventTitle}} were refunded',
      body: '{{amount}} is on its way back to your card, and your places have been released.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
  'events.ticket_payout_sent': {
    email: {
      subject: 'Your ticket takings for {{eventTitle}} are on their way',
      body: emailLayout(
        `        <mj-text>We have transferred <strong>{{amount}}</strong> to your payout account for <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>That is the face value of every ticket that settled, after discounts and refunds. The service fee buyers paid is not part of it.</mj-text>
        <mj-text>The full breakdown is on the event's Money page: {{moneyUrl}}</mj-text>
${button('See the event')}`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Ticket takings sent for {{eventTitle}}',
      body: '{{amount}} has been transferred to your payout account. The breakdown is at {{moneyUrl}}.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
};
