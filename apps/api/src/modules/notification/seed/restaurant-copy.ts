/**
 * The English copy for P81's reservation and waitlist triggers (`RST-1`;
 * feature map §22, §32 "Business: reservation confirm/reminder, waitlist/table
 * ready"):
 *
 * - `business.reservation_confirmed` — the table is booked, with its code;
 * - `business.reservation_reminder` — it is coming up (one per configured offset);
 * - `business.reservation_update` — it moved, was cancelled, or a no-show was
 *   recorded; `update` is the sentence the API composed;
 * - `business.waitlist_joined` — the place in line and the quoted wait;
 * - `business.waitlist_ready` — the party reached the front;
 * - `business.table_ready` — the table is ready, with the claim window;
 * - `business.waitlist_update` — the party left the line without being seated.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires
 * the trigger.** Times are ISO instants — the engine does not know the
 * recipient's zone (the P60 rule) — and the apps format the deep-linked page.
 * No fee is ever quoted in a notice: what a cancellation costs is on the
 * reservation, beside the policy it was fixed with.
 *
 * `{{statusUrl}}` and `{{reservationUrl}}` are absolute links for the email and
 * SMS bodies, and are `{{#if}}`-guarded everywhere: a guest with no account has
 * no page to sign in to, and a status link is minted only for a party with no
 * account. A **push** deep link is a different thing — `DeepLinkTemplateSchema`
 * takes a path, so that the apps and the web can each put their own origin in
 * front of it — so those are `/reservations/{{reservationId}}` and
 * `/waitlist/{{partyId}}`, and a row whose deep link is a whole URL is read as
 * having none at all (PRD §12 q541).
 */

import type { AccountCopy } from './account-copy.js';

/**
 * The one MJML shell every non-Account email uses.
 *
 * Exported since P82, which writes the business post notice: a second copy of
 * this layout would drift from this one the first time a colour changed.
 */
export function emailLayout(inner: string, footer: string): string {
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

const GUEST_FOOTER = 'You are receiving this because you booked a table through {{siteName}}.';

function button(label: string): string {
  return `        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${label}</mj-button>`;
}

export const RESTAURANT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.reservation_confirmed': {
    email: {
      subject: 'Your table at {{businessName}} is booked',
      body: emailLayout(
        `        <mj-text><strong>{{businessName}}</strong> has your table for {{partySize}} on {{startsAt}}.</mj-text>
        <mj-text>Your confirmation code is <strong>{{code}}</strong> — give it at the door or type it at the kiosk.</mj-text>
        {{#if reservationUrl}}${button('See the booking')}{{/if}}`,
        GUEST_FOOTER,
      ),
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
    sms: {
      body: '{{siteName}}: {{businessName}} has your table for {{partySize}} on {{startsAt}}. Code {{code}}.{{#if reservationUrl}} {{{reservationUrl}}}{{/if}}',
    },
    push: {
      subject: 'Table booked',
      body: '{{businessName}} · {{partySize}} on {{startsAt}}',
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
    inbox: {
      subject: 'Your table at {{businessName}} is booked',
      body: 'A table for {{partySize}} on {{startsAt}}. Confirmation code {{code}}.',
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
  },
  'business.reservation_reminder': {
    email: {
      subject: 'Your table at {{businessName}} is coming up',
      body: emailLayout(
        `        <mj-text>A reminder that <strong>{{businessName}}</strong> is expecting {{partySize}} on {{startsAt}}.</mj-text>
        <mj-text>Your confirmation code is <strong>{{code}}</strong>. If your plans have changed, let them know.</mj-text>
        {{#if reservationUrl}}${button('See the booking')}{{/if}}`,
        GUEST_FOOTER,
      ),
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
    sms: {
      body: '{{siteName}}: a reminder — {{businessName}} expects {{partySize}} on {{startsAt}}. Code {{code}}.{{#if reservationUrl}} {{{reservationUrl}}}{{/if}}',
    },
    push: {
      subject: 'Table coming up',
      body: '{{businessName}} · {{partySize}} on {{startsAt}}',
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
  },
  'business.reservation_update': {
    email: {
      subject: 'An update about your table at {{businessName}}',
      body: emailLayout(
        `        <mj-text>{{update}}</mj-text>
        <mj-text>The booking was for {{startsAt}}.</mj-text>
        {{#if reservationUrl}}${button('See the booking')}{{/if}}`,
        GUEST_FOOTER,
      ),
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
    sms: {
      body: '{{siteName}} · {{businessName}}: {{update}} ({{startsAt}}){{#if reservationUrl}} {{{reservationUrl}}}{{/if}}',
    },
    push: {
      subject: '{{businessName}}',
      body: '{{update}}',
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
    inbox: {
      subject: 'An update about your table at {{businessName}}',
      body: '{{update}} The booking was for {{startsAt}}.',
      deepLinkTpl: '/reservations/{{reservationId}}',
    },
  },
  'business.waitlist_joined': {
    sms: {
      body: '{{siteName}}: {{businessName}} has your party of {{partySize}} at number {{position}} in the queue{{#if waitMinutes}}, roughly {{waitMinutes}} min{{/if}}.{{#if statusUrl}} Watch your place: {{{statusUrl}}}{{/if}}',
    },
    push: {
      subject: 'You are on the waitlist',
      body: '{{businessName}} · number {{position}} in the queue',
      deepLinkTpl: '/waitlist/{{partyId}}',
    },
  },
  'business.waitlist_ready': {
    sms: {
      body: '{{siteName}}: your party is next in the queue at {{businessName}}. Please be nearby.{{#if statusUrl}} {{{statusUrl}}}{{/if}}',
    },
    push: {
      subject: 'You are next',
      body: 'Your party is next in the queue at {{businessName}}.',
      deepLinkTpl: '/waitlist/{{partyId}}',
    },
  },
  'business.table_ready': {
    sms: {
      body: '{{siteName}}: your table at {{businessName}} is ready. Please see the host within {{claimMinutes}} min.{{#if statusUrl}} {{{statusUrl}}}{{/if}}',
    },
    push: {
      subject: 'Your table is ready',
      body: '{{businessName}} · please see the host within {{claimMinutes}} min',
      deepLinkTpl: '/waitlist/{{partyId}}',
    },
  },
  // P97b · `RST-2`: the Guest Manager's texts. SMS only; `body` is the host's own words.
  'business.guest_text': {
    sms: {
      body: '{{businessName}}: {{{body}}}',
    },
  },
  'business.to_go_ready': {
    sms: {
      body: '{{siteName}}: {{guestName}}, your to-go order at {{businessName}} is ready to collect.',
    },
  },
  'business.waitlist_update': {
    sms: {
      body: '{{siteName}} · {{businessName}}: {{update}}{{#if statusUrl}} {{{statusUrl}}}{{/if}}',
    },
    push: {
      subject: '{{businessName}}',
      body: '{{update}}',
      deepLinkTpl: '/waitlist/{{partyId}}',
    },
  },
};
