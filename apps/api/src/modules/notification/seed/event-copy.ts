/**
 * The English copy for `events.new_event`, which P43 fires when a group event
 * is published with `announce: true` (`EVT-3`, feature map §11, §32).
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** Its own file and its own MJML shell, for the reason
 * `business-copy.ts`, `content-copy.ts` and `group-copy.ts` each give.
 *
 * `startsAt` arrives as an ISO instant and is rendered as given; formatting it
 * in the recipient's zone and language is P49's calendar work, and a template
 * that guessed a zone would tell somebody in Tokyo a Berlin time without saying so.
 */

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string): string {
  return emailFrame(
    `${inner}`,
    `You are receiving this because you belong to a group on {{siteName}}. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

export const EVENT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.new_event': {
    email: {
      subject: 'New in {{groupName}}: {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{groupName}}</strong> has published a new event: <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>It starts {{startsAt}}.</mj-text>
        <mj-button href="{{deepLink}}">See the event</mj-button>`),
      deepLinkTpl: '{{eventUrl}}',
    },
    push: {
      subject: 'New event in {{groupName}}',
      body: '{{eventTitle}}',
      deepLinkTpl: '{{eventUrl}}',
    },
    inbox: {
      subject: 'New in {{groupName}}: {{eventTitle}}',
      body: '{{groupName}} has published a new event.',
      deepLinkTpl: '{{eventUrl}}',
    },
  },
};
