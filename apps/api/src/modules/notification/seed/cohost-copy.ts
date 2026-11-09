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
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string): string {
  return emailFrame(
    `${inner}`,
    `You are receiving this because of an event on {{siteName}}. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

export const COHOST_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.cohost_invited': {
    email: {
      subject: '{{invitedByName}} asked you to co-host {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{invitedByName}}</strong> asked you to co-host <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>As a co-host you can change the details, invite guests and send updates. Open the event to accept or decline.</mj-text>
        <mj-button href="{{deepLink}}">Open the event</mj-button>`),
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
        <mj-button href="{{deepLink}}">See the event</mj-button>`),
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
