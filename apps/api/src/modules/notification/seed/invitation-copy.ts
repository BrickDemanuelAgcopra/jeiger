/**
 * The English copy for P46's three triggers (`CS-4`, `CS-5`, `NOT-2`; PDD §8.4,
 * §12; feature map §12, §32):
 *
 * - `new.event_invitation` — a participant is invited to answer a Meetup or
 *   Date Event's cost share;
 * - `new.event_counter_proposal` — the organizer hears a participant proposed
 *   another share, time or venue;
 * - `new.event_decision` — the organizer hears a participant accepted or
 *   declined (and, from P47, a participant hears the organizer's decision).
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.**
 *
 * ## Two links, deliberately
 *
 * Email and SMS go to somebody who may have no account, so they carry
 * `{{{inviteUrl}}}` — the single-use link. It is **triple-stashed** because
 * Handlebars escapes `=` to `&#x3D;`, which an `href` survives and a plain-text
 * SMS does not; the value is safe to emit raw because the API builds it from the
 * configured origin, a uuid and a base64url token and refuses anything else
 * (`buildInviteUrl`). Push and inbox deep-link to the in-app form
 * (`/events/{{eventId}}/invitation`), which the session answers — so a token
 * never lands in an `inbox_items` row, where it would outlive the message.
 *
 * `startsAt` and `expiresAt` arrive as ISO instants, rendered as given, for the
 * reason `event-copy.ts` records. Every value inside `rows` and `products` is
 * always present (an image is `''` rather than absent) because the renderer runs
 * Handlebars in strict mode.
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

const INVITEE_FOOTER =
  'You are receiving this because {{organizerName}} invited you to an event on {{siteName}}.';
const ORGANIZER_FOOTER = 'You are receiving this because you organized an event on {{siteName}}.';

const INVITATION_EMAIL = `{{#if styleBackground}}        <mj-text container-background-color="{{styleBackground}}" color="{{styleForeground}}" align="center" font-size="22px" font-weight="700" padding="20px">{{eventTitle}}</mj-text>{{/if}}
        <mj-text><strong>{{organizerName}}</strong> invited you to <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>Starts: {{startsAt}}{{#if venueName}}<br />Venue: {{venueName}}{{/if}}<br />{{estimateText}}</mj-text>
{{#each products}}
        {{#if imageUrl}}<mj-image src="{{imageUrl}}" alt="{{name}}" width="280px" border-radius="8px" />{{/if}}
        <mj-text align="center" font-size="13px">{{name}}{{#if priceText}} · {{priceText}}{{/if}}</mj-text>
{{/each}}
        <mj-table>
          <tr style="text-align:left;border-bottom:1px solid #e4e7eb;"><th>Who</th><th>Share</th><th>Amount</th></tr>
{{#each rows}}
          <tr><td>{{name}}</td><td>{{pctText}}</td><td>{{amountText}}</td></tr>
{{/each}}
        </mj-table>
        <mj-text>Approve, decline or propose another share, time or venue. The link works once and expires {{expiresAt}}.</mj-text>
        <mj-button href="{{{inviteUrl}}}" background-color="#ff5a1f" border-radius="8px">Answer the invitation</mj-button>`;

export const INVITATION_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'new.event_invitation': {
    email: {
      subject: '{{organizerName}} invited you to {{eventTitle}}',
      body: emailLayout(INVITATION_EMAIL, INVITEE_FOOTER),
      deepLinkTpl: '/events/{{eventId}}/invitation',
    },
    sms: {
      body: '{{siteName}}: {{organizerName}} invited you to {{eventTitle}} ({{startsAt}}). Answer here: {{{inviteUrl}}}',
    },
    push: {
      subject: 'Invitation: {{eventTitle}}',
      body: '{{organizerName}} invited you. Approve, decline or counter-propose.',
      deepLinkTpl: '/events/{{eventId}}/invitation',
    },
    inbox: {
      subject: 'Invitation: {{eventTitle}}',
      body: '{{organizerName}} invited you to {{eventTitle}}, starting {{startsAt}}. {{estimateText}}',
      deepLinkTpl: '/events/{{eventId}}/invitation',
    },
  },
  'new.event_counter_proposal': {
    email: {
      subject: '{{participantName}} proposed a change to {{eventTitle}}',
      body: emailLayout(
        `        <mj-text><strong>{{participantName}}</strong> counter-proposed for <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>{{proposal}}</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Review the proposal</mj-button>`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: '/events/{{eventId}}',
    },
    push: {
      subject: 'Counter-proposal for {{eventTitle}}',
      body: '{{participantName}}: {{proposal}}',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: 'Counter-proposal for {{eventTitle}}',
      body: '{{participantName}} proposed: {{proposal}}',
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
  'new.event_decision': {
    email: {
      subject: '{{actorName}} {{decision}}',
      body: emailLayout(
        `        <mj-text><strong>{{actorName}}</strong> {{decision}} for <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>{{stateText}}</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">See the event</mj-button>`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: '/events/{{eventId}}',
    },
    push: {
      subject: '{{actorName}} {{decision}}',
      body: '{{eventTitle}} — {{stateText}}',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: '{{actorName}} {{decision}}',
      body: '{{eventTitle}} — {{stateText}}',
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
};
