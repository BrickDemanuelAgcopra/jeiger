/**
 * The English copy for the four attendee notices P48 fires from `modules/rsvp`
 * (`RSVP-1`; feature map §32 Events: "RSVP confirm", "reminder", "update",
 * "cancel"):
 *
 * - `events.rsvp_confirmed` — a Yes or Maybe was recorded;
 * - `events.reminder` — an event you said Yes to starts soon;
 * - `events.updated` — an event you are attending changed;
 * - `events.cancelled` — an event you are attending was cancelled.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** `startsAt` arrives as an ISO instant and is rendered as given, for
 * the reason `event-copy.ts` records. `reason` is always present (`''` when the
 * organizer gave none) because the renderer runs Handlebars in strict mode.
 */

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
          You are receiving this because you RSVPed to an event on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const button = (label: string): string =>
  `        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${label}</mj-button>`;

export const RSVP_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.rsvp_confirmed': {
    email: {
      subject: 'RSVP recorded: {{eventTitle}}',
      body: emailLayout(`        <mj-text>Your RSVP to <strong>{{eventTitle}}</strong> is recorded: <strong>{{response}}</strong>{{#if guests}}, bringing {{guests}} guest(s){{/if}}.</mj-text>
        <mj-text>It starts {{startsAt}}.</mj-text>
${button('See the event')}`),
      deepLinkTpl: '{{eventUrl}}',
    },
    inbox: {
      subject: 'RSVP recorded: {{eventTitle}}',
      body: 'You answered {{response}}{{#if guests}} with {{guests}} guest(s){{/if}}.',
      deepLinkTpl: '{{eventUrl}}',
    },
  },
  'events.reminder': {
    email: {
      subject: 'Coming up: {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{eventTitle}}</strong> starts {{startsAt}}.</mj-text>
        <mj-text>Plans changed? Cancel your RSVP so somebody else can have your place.</mj-text>
${button('See the event')}`),
      deepLinkTpl: '{{eventUrl}}',
    },
    push: {
      subject: 'Coming up: {{eventTitle}}',
      body: 'Starts {{startsAt}}.',
      deepLinkTpl: '{{eventUrl}}',
    },
  },
  'events.updated': {
    email: {
      subject: 'Changed: {{eventTitle}}',
      body: emailLayout(`        <mj-text>The organizer has changed <strong>{{eventTitle}}</strong>, an event you RSVPed to.</mj-text>
        <mj-text>It now starts {{startsAt}}. Check the details before you go.</mj-text>
${button('See what changed')}`),
      deepLinkTpl: '{{eventUrl}}',
    },
    push: {
      subject: 'Event changed',
      body: '{{eventTitle}} was updated.',
      deepLinkTpl: '{{eventUrl}}',
    },
    inbox: {
      subject: 'Changed: {{eventTitle}}',
      body: 'The organizer changed this event. It starts {{startsAt}}.',
      deepLinkTpl: '{{eventUrl}}',
    },
  },
  'events.cancelled': {
    email: {
      subject: 'Cancelled: {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{eventTitle}}</strong>, planned for {{startsAt}}, has been cancelled.</mj-text>
        {{#if reason}}<mj-text>The organizer said: {{reason}}</mj-text>{{/if}}
${button('See the event')}`),
      deepLinkTpl: '{{eventUrl}}',
    },
    sms: {
      body: '{{siteName}}: {{eventTitle}} ({{startsAt}}) has been cancelled.',
    },
    push: {
      subject: 'Event cancelled',
      body: '{{eventTitle}} has been cancelled.',
      deepLinkTpl: '{{eventUrl}}',
    },
    inbox: {
      subject: 'Cancelled: {{eventTitle}}',
      body: '{{#if reason}}The organizer said: {{reason}}{{else}}The organizer cancelled this event.{{/if}}',
      deepLinkTpl: '{{eventUrl}}',
    },
  },
};
