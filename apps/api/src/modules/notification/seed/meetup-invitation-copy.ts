/**
 * The English copy for TASK-174's Meetup invitations and reminders (`NOT-3`,
 * `NOT-4`; PRD §12 q1277, q1280).
 *
 * `{{{inviteUrl}}}` and `{{{eventUrl}}}` are **triple-stashed** for the reason
 * `invitation-copy.ts` gives: Handlebars would HTML-escape the `=` of the
 * token's query string, and the link is built by the API from its own base
 * URL, never from a guest's words. An emailed guest's reminder links to their
 * own invitation link; an account holder's to the event page. Neither is a
 * deep link template — a token never goes into `deepLinkTpl`.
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
          You are receiving this because somebody invited you to an event on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const MEETUP_INVITATION_COPY: Readonly<
  Record<string, Readonly<Record<string, AccountCopy>>>
> = {
  'events.meetup_invitation': {
    email: {
      subject: '{{hostName}} invited you to {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{hostName}}</strong> invited you to <strong>{{eventTitle}}</strong>.</mj-text>
        <mj-text>{{startsAt}}</mj-text>
        <mj-text>No account needed: open the invitation to see the details and say whether you are going.</mj-text>
        <mj-button href="{{{inviteUrl}}}" background-color="#ff5a1f" border-radius="8px">Open the invitation</mj-button>
        <mj-text font-size="12px" color="#7b8794">This link is yours alone; anyone who has it can answer as you.</mj-text>`),
    },
  },
  'events.broadcast_contact': {
    email: {
      subject: '{{title}} — {{subjectName}}',
      body: emailLayout(`        <mj-text font-size="13px" color="#52606d">{{senderName}} · {{subjectName}}</mj-text>
        <mj-text font-size="18px" font-weight="700">{{title}}</mj-text>
        <mj-text>{{body}}</mj-text>
        <mj-button href="{{{link}}}" background-color="#ff5a1f" border-radius="8px">Open the event</mj-button>`),
    },
  },
  'events.meetup_reminder': {
    email: {
      subject: 'Reminder: {{eventTitle}}',
      body: emailLayout(`        <mj-text><strong>{{eventTitle}}</strong> is coming up: {{startsAt}}.</mj-text>
        <mj-text>Open it to see the details or change your answer.</mj-text>
        <mj-button href="{{{eventUrl}}}" background-color="#ff5a1f" border-radius="8px">Open the event</mj-button>`),
    },
    push: {
      subject: '{{eventTitle}}',
      body: 'Coming up: {{startsAt}}.',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: 'Reminder: {{eventTitle}}',
      body: 'Coming up: {{startsAt}}.',
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
};
