/**
 * The English copy for the three settlement notices (`CS-8`, `PAY-3`; PDD §13
 * "Settlement"; P77 · TASK-077a):
 *
 * - `account.settlement_payment_due` — a payer's share is due and must be paid
 *   through the link: no saved card, a decline, or a reminder;
 * - `account.settlement_charged` — a share was taken (a receipt);
 * - `account.settlement_refunded` — a cancelled event's share came back.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** Transactional, like `account.billing_failure`: money a person owes
 * is not a message they can mute.
 *
 * ## Two links, deliberately (the P46 rule)
 *
 * Email and SMS reach somebody who may have no account, so they carry
 * `{{{payUrl}}}` — the pay link with its token, triple-stashed because
 * Handlebars escapes `=` and a text message does not survive `&#x3D;`; the API
 * builds it from the configured origin, a uuid and a minted token and nothing
 * else (`buildPayUrl`). Push and inbox link the signed-in
 * `/settlements/{{chargeId}}`, so a token never lands in an `inbox_items` row.
 * A `{ userId }` recipient is reached by push and inbox only (q247) and is
 * triggered with an empty `payUrl`.
 *
 * ## Hours, never a clock time
 *
 * The engine does not know the payer's zone (P60's rule): "you have 72 hours"
 * is true wherever it is read. `amount` arrives formatted by the API.
 */

import type { AccountCopy } from './account-copy.js';

const SESSION_LINK = '/settlements/{{chargeId}}';

function settlementEmail(inner: string, button: string | null): string {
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
${button ?? ''}
      </mj-column>
    </mj-section>
    <mj-section padding="8px 0 24px">
      <mj-column>
        <mj-text align="center" font-size="12px" color="#7b8794">
          You are receiving this because you agreed to share the cost of an event on {{siteName}}.
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const SETTLEMENT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'account.settlement_payment_due': {
    email: {
      subject: 'Your share of {{eventTitle}} is due',
      body: settlementEmail(
        `        <mj-text>Your share of {{eventTitle}} is {{amount}}.</mj-text>
        {{#if declined}}<mj-text>We could not take it from your saved card, so please pay it here.</mj-text>{{/if}}
        <mj-text>You have {{hoursLeft}} hours to pay.</mj-text>`,
        `        <mj-button href="{{{payUrl}}}" background-color="#ff5a1f" border-radius="8px">Pay {{amount}}</mj-button>`,
      ),
    },
    sms: {
      body: '{{siteName}}: your share of {{eventTitle}} is {{amount}}. Pay within {{hoursLeft}} hours: {{{payUrl}}}',
    },
    push: {
      subject: 'Your share is due',
      body: 'Your share of {{eventTitle}} is {{amount}}. You have {{hoursLeft}} hours to pay.',
      deepLinkTpl: SESSION_LINK,
    },
    inbox: {
      subject: 'Your share of {{eventTitle}} is due',
      body: 'Your share of {{eventTitle}} is {{amount}}.{{#if declined}} Your saved card was declined.{{/if}} You have {{hoursLeft}} hours to pay.',
      deepLinkTpl: SESSION_LINK,
    },
  },
  'account.settlement_charged': {
    email: {
      subject: 'You paid {{amount}} for {{eventTitle}}',
      body: settlementEmail(
        `        <mj-text>We charged {{amount}} for your share of {{eventTitle}}.</mj-text>
        {{#if decidedByRps}}<mj-text>The Rock-Paper-Scissors Challenge decided who pays.</mj-text>{{/if}}`,
        null,
      ),
      deepLinkTpl: SESSION_LINK,
    },
    push: {
      subject: 'Payment received',
      body: 'We charged {{amount}} for your share of {{eventTitle}}.',
      deepLinkTpl: SESSION_LINK,
    },
    inbox: {
      subject: 'You paid your share of {{eventTitle}}',
      body: 'We charged {{amount}} for your share of {{eventTitle}}.',
      deepLinkTpl: SESSION_LINK,
    },
  },
  'account.settlement_refunded': {
    email: {
      subject: 'Refund for {{eventTitle}}',
      body: settlementEmail(
        `        <mj-text>{{eventTitle}} was cancelled, and we refunded {{amount}} of your share.</mj-text>
        {{#if retained}}<mj-text>The venue had accepted the booking, so its deposit was kept, as the venue’s terms allow.</mj-text>{{/if}}
        <mj-text>Your bank may take a few days to show it.</mj-text>`,
        null,
      ),
      deepLinkTpl: SESSION_LINK,
    },
    push: {
      subject: 'Refund on its way',
      body: 'We refunded {{amount}} of your share of {{eventTitle}}.',
      deepLinkTpl: SESSION_LINK,
    },
    inbox: {
      subject: 'Refund for {{eventTitle}}',
      body: 'We refunded {{amount}} of your share of {{eventTitle}}.{{#if retained}} The venue’s deposit was kept.{{/if}}',
      deepLinkTpl: SESSION_LINK,
    },
  },
};
