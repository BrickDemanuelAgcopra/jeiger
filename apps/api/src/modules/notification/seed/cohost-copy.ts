/**
 * The English copy for TASK-171's co-host notices (`EVT-14`, PDD §8.13):
 * `events.cohost_invited` to the person asked, `events.cohost_answered` and
 * `events.cancelled_by_cohost` to the event's creator.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** Its own file and its own MJML shell, for the reason
 * `event-copy.ts` gives — that shell's footer speaks of a group, and a Meetup
 * Event's co-host is asked by a person, not a group.
 *
 * `answer` arrives as `accepted` or `declined`, and the push and inbox lines are
 * written so that either word reads as a sentence.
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
          You are receiving this because of an event on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const COHOST_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.cohost_invited': {
    email: {
      subject: '{{invitedByName}} asked you to co-host {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{invitedByName}}</strong> asked you to co-host <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>As a co-host you can change the details, invite guests and send updates. Open the event to accept or decline.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Open the event</mj-button>`),
      deepLinkTpl: '/events/{{eventId}}',
    },
    push: {
      subject: 'Co-host {{eventTitle}}?',
      body: '{{invitedByName}} asked you to co-host.',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: '{{invitedByName}} asked you to co-host {{eventTitle}}',
      body: 'Open the event to accept or decline.',
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
  'events.cohost_answered': {
    push: {
      subject: '{{eventTitle}}',
      body: '{{cohostName}} {{answer}} your co-host invitation.',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: '{{cohostName}} {{answer}} your co-host invitation',
      body: '{{eventTitle}}',
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
  'events.cancelled_by_cohost': {
    email: {
      subject: '{{cohostName}} cancelled {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{cohostName}}</strong>, a co-host, cancelled <strong>{{eventTitle}}</strong>.</mj-text>
        {{#if reason}}<mj-text>Their reason: {{reason}}</mj-text>{{/if}}
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">See the event</mj-button>`),
      deepLinkTpl: '/events/{{eventId}}',
    },
    push: {
      subject: '{{eventTitle}} was cancelled',
      body: '{{cohostName}}, a co-host, cancelled it.',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: '{{cohostName}} cancelled {{eventTitle}}',
      body: 'A co-host cancelled your event.',
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
};
