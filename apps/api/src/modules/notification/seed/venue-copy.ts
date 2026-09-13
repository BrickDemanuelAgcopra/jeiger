/**
 * The English copy for P44's three triggers (`EVT-4`, `RST-4`, `INB-1`; PDD §8.5;
 * feature map §11, §24, §32):
 *
 * - `business.venue_request` — an organizer's event was routed to the venue as a
 *   Venue request thread;
 * - `business.theme_product_used` — an event uses the business's products as
 *   its theme;
 * - `events.venue_booking_decision` — the venue answered the organizer.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** Its own file and MJML shell, for the reason `business-copy.ts` and
 * `event-copy.ts` each give.
 *
 * `slotStart` arrives as an ISO instant and is rendered as given, for the reason
 * `event-copy.ts` records: a template that guessed a zone would tell a venue in
 * Lisbon a Berlin time without saying so. `decision` and `detail` are sentences
 * the trigger composes, so a proposed time and a note reach the organizer
 * without the template branching on a status.
 */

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

const BUSINESS_FOOTER =
  'You are receiving this because you manage {{businessName}} on {{siteName}}.';
const ORGANIZER_FOOTER = 'You are receiving this because you organized an event on {{siteName}}.';

export const VENUE_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.venue_request': {
    email: {
      subject: 'Venue request: {{eventTitle}}',
      body: emailLayout(
        `        <mj-text>An organizer would like to hold <strong>{{eventTitle}}</strong> at <strong>{{businessName}}</strong>.</mj-text>
        <mj-text>Starts: {{slotStart}}<br />Party size: {{partySize}}</mj-text>
        <mj-text>Accept it, decline it or propose another time from your inbox.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Open the request</mj-button>`,
        BUSINESS_FOOTER,
      ),
      deepLinkTpl: '{{inboxUrl}}',
    },
    push: {
      subject: 'Venue request for {{businessName}}',
      body: '{{eventTitle}} · party of {{partySize}}',
      deepLinkTpl: '{{inboxUrl}}',
    },
    inbox: {
      subject: 'Venue request: {{eventTitle}}',
      body: 'Party of {{partySize}}, starting {{slotStart}}. Accept, decline or propose a time.',
      deepLinkTpl: '{{inboxUrl}}',
    },
  },
  'business.theme_product_used': {
    email: {
      subject: '{{eventTitle}} features your products',
      body: emailLayout(
        `        <mj-text>An event, <strong>{{eventTitle}}</strong>, uses products from <strong>{{businessName}}</strong> as its theme: {{productNames}}.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">See it in your inbox</mj-button>`,
        BUSINESS_FOOTER,
      ),
      deepLinkTpl: '{{inboxUrl}}',
    },
    inbox: {
      subject: '{{eventTitle}} features your products',
      body: 'Theme products: {{productNames}}.',
      deepLinkTpl: '{{inboxUrl}}',
    },
  },
  'events.venue_booking_decision': {
    email: {
      subject: '{{venueName}} answered about {{eventTitle}}',
      body: emailLayout(
        `        <mj-text><strong>{{venueName}}</strong> {{decision}} for <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>{{detail}}</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">See the event</mj-button>`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: '{{eventUrl}}',
    },
    push: {
      subject: '{{venueName}} {{decision}}',
      body: '{{eventTitle}}',
      deepLinkTpl: '{{eventUrl}}',
    },
    inbox: {
      subject: '{{venueName}} {{decision}}',
      body: '{{eventTitle}} — {{detail}}',
      deepLinkTpl: '{{eventUrl}}',
    },
  },
};
