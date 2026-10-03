/**
 * The English copy for the four fundraising notices P103b fires from
 * `modules/rsvp` (`RSVP-5`; feature map §14 row 6, §28 row 4, §32 Events):
 *
 * - `events.donation_received` — the donor's receipt;
 * - `events.donation_refunded` — a gift went back;
 * - `events.pledge_reminder` — the campaign closes soon and the pledge is open;
 * - `events.fundraising_payout_sent` — to the organizer: the gifts were transferred.
 *
 * The rules `rsvp-ticket-copy.ts` states hold here: copy ships with the prompt
 * that fires the trigger, money is a number and an ISO code, an instant is an
 * ISO string rendered as given, and **the deep link is the event's page**
 * (`EVENT_DEEP_LINK_TEMPLATE`), where the totals bar and the Donate button are.
 *
 * The receipt names the gift and the total charged, never the donor list: an
 * anonymous donor's receipt is still theirs.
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

const DONOR_FOOTER = 'You are receiving this because you gave to a campaign on {{siteName}}.';
const PLEDGER_FOOTER = 'You are receiving this because you pledged to a campaign on {{siteName}}.';
const ORGANIZER_FOOTER = 'You are receiving this because you organize an event on {{siteName}}.';

const button = (label: string): string =>
  `        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${label}</mj-button>`;

export const RSVP_FUNDRAISING_COPY: Readonly<
  Record<string, Readonly<Record<string, AccountCopy>>>
> = {
  'events.donation_received': {
    email: {
      subject: 'Thank you for giving to {{eventTitle}}',
      body: emailLayout(
        `        <mj-text>Thank you — your gift of <strong>{{amount}}</strong> to <strong>{{eventTitle}}</strong> went through.</mj-text>
        <mj-text>Keep this email as your receipt.</mj-text>
${button('See the campaign')}`,
        DONOR_FOOTER,
      ),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Thank you for giving to {{eventTitle}}',
      body: 'Your gift of {{amount}} went through.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
  'events.donation_refunded': {
    email: {
      subject: 'Your gift to {{eventTitle}} was refunded',
      body: emailLayout(
        `        <mj-text>We have refunded <strong>{{amount}}</strong> of your gift to <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>It can take a few days to appear on your card statement.</mj-text>
${button('See the campaign')}`,
        DONOR_FOOTER,
      ),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Gift refunded',
      body: '{{eventTitle}}: {{amount}} is on its way back to your card.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your gift to {{eventTitle}} was refunded',
      body: '{{amount}} is on its way back to your card.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
  'events.pledge_reminder': {
    email: {
      subject: '{{eventTitle}} closes soon',
      body: emailLayout(
        `        <mj-text>You pledged <strong>{{amount}}</strong> to <strong>{{eventTitle}}</strong>, and the campaign closes on {{deadline}}.</mj-text>
        <mj-text>If you would still like to give, you can keep your pledge on the campaign page.</mj-text>
${button('Keep my pledge')}`,
        PLEDGER_FOOTER,
      ),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Your pledge is still open',
      body: '{{eventTitle}} closes on {{deadline}}.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: '{{eventTitle}} closes soon',
      body: 'You pledged {{amount}}. The campaign closes on {{deadline}}.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
  'events.fundraising_payout_sent': {
    email: {
      subject: 'The gifts to {{eventTitle}} are on their way',
      body: emailLayout(
        `        <mj-text>We have transferred <strong>{{amount}}</strong> raised for <strong>{{eventTitle}}</strong> to your payout account.</mj-text>
        <mj-text>That is every gift that settled, after refunds. The donation fee donors paid is not part of it.</mj-text>
${button('See the event')}`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Gifts sent for {{eventTitle}}',
      body: '{{amount}} has been transferred to your payout account.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
};
