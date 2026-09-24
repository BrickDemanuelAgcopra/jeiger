/**
 * The English copy for the two waitlist notices P86a fires from `modules/rsvp`
 * (`RSVP-2`; feature map §14 row 2, §32 Events "waitlist promotion"):
 *
 * - `events.waitlist_promoted` — a place has been held for you until `claimBy`;
 * - `events.waitlist_expired` — the window closed and the place went on.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.**
 *
 * Two things are deliberate. The deadline is described in **minutes** rather
 * than as a clock time — the engine does not know the recipient's time zone
 * (the P60 rule) — with `claimBy` beside it for a client that does. And the
 * deep link is `EVENT_DEEP_LINK_TEMPLATE`, a **path with the id in it**: a
 * variable holding a whole URL is what `DeepLinkTemplateSchema` reads as no link
 * at all, which is the state sixty-eight seeded rows are in (PRD §12 q541).
 */

import { EVENT_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';

function emailLayout(inner: string): string {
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
          You are receiving this because you joined the waitlist for an event on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const button = (label: string): string =>
  `        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${label}</mj-button>`;

export const RSVP_WAITLIST_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.waitlist_promoted': {
    email: {
      subject: 'A place has opened: {{eventTitle}}',
      body: emailLayout(`        <mj-text>A place has opened at <strong>{{eventTitle}}</strong>, and it is being held for you.</mj-text>
        <mj-text>Say Yes within <strong>{{claimWindowMinutes}} minutes</strong> to keep it. After that it goes to the next person in the queue.</mj-text>
        <mj-text>The event starts {{startsAt}}.</mj-text>
${button('Claim your place')}`),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'A place has opened',
      body: '{{eventTitle}}: claim it within {{claimWindowMinutes}} minutes.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'A place has opened: {{eventTitle}}',
      body: 'It is held for you for {{claimWindowMinutes}} minutes. Say Yes to keep it.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
  'events.waitlist_expired': {
    email: {
      subject: 'Your place at {{eventTitle}} went to the next person',
      body: emailLayout(`        <mj-text>The place we were holding for you at <strong>{{eventTitle}}</strong> was not claimed in time, so it has gone to the next person in the queue.</mj-text>
        <mj-text>You can join the waitlist again if you still want to come — the event starts {{startsAt}}.</mj-text>
${button('See the event')}`),
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: 'Your held place expired',
      body: '{{eventTitle}}: the place went to the next person.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: 'Your place at {{eventTitle}} expired',
      body: 'It was not claimed in time and has gone to the next person. You can join the waitlist again.',
      deepLinkTpl: EVENT_DEEP_LINK_TEMPLATE,
    },
  },
};
