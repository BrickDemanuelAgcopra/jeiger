/**
 * The English copy for the seven dues notices P103a fires from `modules/rsvp`
 * (`RSVP-5`; feature map §14 row 7, §28 row 4, §32 Events):
 *
 * - `events.dues_renewal_upcoming` — your card will be charged on a date;
 * - `events.dues_paid` — it was, and you are paid through a date;
 * - `events.dues_payment_failed` — it was declined, and will be tried again;
 * - `events.dues_lapsed` — every retry failed and the period is unpaid;
 * - `events.dues_waived` — an organizer forgave a period;
 * - `events.dues_refunded` — a payment went back;
 * - `events.dues_payout_sent` — to the organizer: the dues were transferred.
 *
 * The rules `rsvp-ticket-copy.ts` states hold here: copy ships with the prompt
 * that fires the trigger, money is a number and an ISO code, and an instant is
 * an ISO string rendered as given. **The deep link is the group's page**
 * (`DUES_DEEP_LINK_TEMPLATE`), where the member's dues are and where they pay a
 * period by hand.
 *
 * The waiver notice carries **no note**: the organizer's note is for the
 * organizer's records, and a free-text field written about a member and mailed
 * to them is a field nobody wrote expecting it to be sent.
 */

import { DUES_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';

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

const MEMBER_FOOTER = 'You are receiving this because you pay membership dues on {{siteName}}.';
const ORGANIZER_FOOTER = 'You are receiving this because you organize a group on {{siteName}}.';

const button = (label: string): string =>
  `        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${label}</mj-button>`;

export const RSVP_DUES_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.dues_renewal_upcoming': {
    email: {
      subject: 'Your {{groupName}} dues renew soon',
      body: emailLayout(
        `        <mj-text>Your membership dues for <strong>{{groupName}}</strong> renew on {{dueAt}}.</mj-text>
        <mj-text>We will charge <strong>{{amount}}</strong> to your saved card. If you would rather stop, cancel before then on the group page — you keep what you have paid for until the end of the period.</mj-text>
${button('See your dues')}`,
        MEMBER_FOOTER,
      ),
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Dues renewing soon',
      body: '{{groupName}}: {{amount}} on {{dueAt}}.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your {{groupName}} dues renew soon',
      body: '{{amount}} will be charged to your saved card on {{dueAt}}.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
  },
  'events.dues_paid': {
    email: {
      subject: 'Your {{groupName}} dues are paid',
      body: emailLayout(
        `        <mj-text>Thank you — we charged <strong>{{amount}}</strong> for your <strong>{{groupName}}</strong> membership.</mj-text>
        <mj-text>You are paid up until {{paidThrough}}.</mj-text>
${button('See your dues')}`,
        MEMBER_FOOTER,
      ),
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your {{groupName}} dues are paid',
      body: '{{amount}} received. You are paid up until {{paidThrough}}.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
  },
  'events.dues_payment_failed': {
    email: {
      subject: 'Your {{groupName}} dues payment did not go through',
      body: emailLayout(
        `        <mj-text>We tried to charge <strong>{{amount}}</strong> for your <strong>{{groupName}}</strong> membership and your card declined it.</mj-text>
        <mj-text>{{#if nextRetryAt}}We will try again on {{nextRetryAt}}. {{/if}}You can pay now from the group page, or add a different card in your billing settings.</mj-text>
${button('Pay your dues')}`,
        MEMBER_FOOTER,
      ),
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Dues payment declined',
      body: '{{groupName}}: your card declined {{amount}}. Tap to pay.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your {{groupName}} dues payment did not go through',
      body: 'Your card declined {{amount}}. Pay from the group page, or add a different card.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
  },
  'events.dues_lapsed': {
    email: {
      subject: 'Your {{groupName}} dues are unpaid',
      body: emailLayout(
        `        <mj-text>We could not collect <strong>{{amount}}</strong> for your <strong>{{groupName}}</strong> membership, and we have stopped trying.</mj-text>
        <mj-text>Your dues are now unpaid. You can still pay from the group page whenever you are ready.</mj-text>
${button('Pay your dues')}`,
        MEMBER_FOOTER,
      ),
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Dues unpaid',
      body: '{{groupName}}: {{amount}} is unpaid. Tap to pay.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your {{groupName}} dues are unpaid',
      body: 'We could not collect {{amount}}. You can still pay from the group page.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
  },
  'events.dues_waived': {
    email: {
      subject: 'Your {{groupName}} dues were waived',
      body: emailLayout(
        `        <mj-text>An organizer of <strong>{{groupName}}</strong> has waived your dues for this period.</mj-text>
        <mj-text>You are paid up until {{paidThrough}}, and nothing was charged.</mj-text>
${button('See your dues')}`,
        MEMBER_FOOTER,
      ),
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your {{groupName}} dues were waived',
      body: 'Nothing was charged. You are paid up until {{paidThrough}}.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
  },
  'events.dues_refunded': {
    email: {
      subject: 'Your {{groupName}} dues were refunded',
      body: emailLayout(
        `        <mj-text>We have returned <strong>{{amount}}</strong> for your <strong>{{groupName}}</strong> membership to the card you paid with.</mj-text>
        <mj-text>It can take a few days to appear on your statement.</mj-text>
${button('See your dues')}`,
        MEMBER_FOOTER,
      ),
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Dues refunded',
      body: '{{groupName}}: {{amount}} is on its way back to your card.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your {{groupName}} dues were refunded',
      body: '{{amount}} is on its way back to your card.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
  },
  'events.dues_payout_sent': {
    email: {
      subject: 'Dues for {{groupName}} are on their way',
      body: emailLayout(
        `        <mj-text>We have transferred <strong>{{amount}}</strong> in membership dues for <strong>{{groupName}}</strong> to your payout account.</mj-text>
        <mj-text>That is the dues the member paid. The dues fee is not part of it.</mj-text>
${button('See the group')}`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Dues sent for {{groupName}}',
      body: '{{amount}} in membership dues has been transferred to your payout account.',
      deepLinkTpl: DUES_DEEP_LINK_TEMPLATE,
    },
  },
};
