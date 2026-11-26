/**
 * The English copy for TASK-244i's tournament notices (`TRN-9`; PRD §12 q1366,
 * q1368) and TASK-244d's match notices (`TRN-6`, `TRN-7`; q1370), fired by
 * `modules/tournament` after the commit.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** The repository seeds `en` only (`SEED_LOCALE`); other languages are
 * administrator rows written through `/admin/notifications/templates`.
 *
 * `{{{tournamentUrl}}}`, `{{{inviteUrl}}}` and `{{{billsUrl}}}` are
 * **triple-stashed** for the reason `invitation-copy.ts` gives: the API builds
 * them from its own base URL, and Handlebars would escape the `=` of the
 * invitation's token. The emailed invitation's link carries the token, so it
 * is email only and never a deep link; push and inbox open the tournament
 * page (`/tournaments/{{tournamentId}}`).
 */

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string): string {
  return emailFrame(
    `${inner}`,
    `You are receiving this because of a tournament on {{siteName}}. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

const PAGE = '/tournaments/{{tournamentId}}';

export const TOURNAMENT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.tournament_entry_confirmed': {
    email: {
      subject: 'You are in: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text>Your entry in <strong>{{divisionName}}</strong> at <strong>{{tournamentTitle}}</strong> is confirmed.</mj-text>
        <mj-text>The draw is published once registration closes.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Open the tournament</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: 'Your entry in {{divisionName}} is confirmed.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Entry confirmed: {{tournamentTitle}}',
      body: 'Your entry in {{divisionName}} is confirmed.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_partner_invited': {
    email: {
      subject: '{{captainName}} named you as their partner in {{tournamentTitle}}',
      body: emailLayout(`        <mj-text><strong>{{captainName}}</strong> named you as their doubles partner in <strong>{{divisionName}}</strong> at <strong>{{tournamentTitle}}</strong>.</mj-text>
        <mj-text>Accept or decline by {{expiresAt}}.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Answer the invitation</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: '{{captainName}} named you as their partner in {{divisionName}}.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Partner invitation: {{tournamentTitle}}',
      body: '{{captainName}} named you as their partner in {{divisionName}}. Answer by {{expiresAt}}.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_partner_invited_email': {
    email: {
      subject: '{{captainName}} invited you to play {{tournamentTitle}}',
      body: emailLayout(`        <mj-text><strong>{{captainName}}</strong> invited you to be their doubles partner in <strong>{{divisionName}}</strong> at <strong>{{tournamentTitle}}</strong>.</mj-text>
        <mj-text>Sign in or create an account to accept. The invitation stands until {{expiresAt}}.</mj-text>
        <mj-button href="{{{inviteUrl}}}">Accept the invitation</mj-button>
        <mj-text font-size="12px" mj-class="muted">This link works once; anyone who has it can take the place.</mj-text>`),
    },
  },
  'events.tournament_waitlist_offer': {
    email: {
      subject: 'A place opened: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text>A place opened in <strong>{{divisionName}}</strong> at <strong>{{tournamentTitle}}</strong>.</mj-text>
        <mj-text>Take it by {{expiresAt}}, or it goes to the next entry on the waitlist.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Take the place</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: 'A place opened in {{divisionName}}. Take it by {{expiresAt}}.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'A place opened: {{tournamentTitle}}',
      body: 'A place opened in {{divisionName}}. Take it by {{expiresAt}}.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_payment_due': {
    email: {
      subject: 'Pay to keep your place: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text>Your place in <strong>{{divisionName}}</strong> at <strong>{{tournamentTitle}}</strong> is held until <strong>{{dueAt}}</strong>.</mj-text>
        <mj-text>Your entry fee: {{amount}}. Unpaid, the place goes to the waitlist.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Pay the entry fee</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: 'Pay {{amount}} by {{dueAt}} to keep your place in {{divisionName}}.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Entry fee due: {{tournamentTitle}}',
      body: 'Pay {{amount}} by {{dueAt}} to keep your place in {{divisionName}}.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_draw_published': {
    email: {
      subject: 'The draw is out: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text>The draw for <strong>{{tournamentTitle}}</strong> is published.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">See your matches</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: 'The draw is published.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Draw published: {{tournamentTitle}}',
      body: 'The draw is published. See your matches.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_cancelled': {
    email: {
      subject: 'Cancelled: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text><strong>{{tournamentTitle}}</strong> was cancelled by its organizer.</mj-text>
        {{#if reason}}<mj-text>{{reason}}</mj-text>{{/if}}
        <mj-text>{{refundNote}}</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Open the tournament</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: 'This tournament was cancelled. {{refundNote}}',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Cancelled: {{tournamentTitle}}',
      body: 'This tournament was cancelled. {{refundNote}}',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_fee_bill_failed': {
    email: {
      subject: 'Your tournament fee bill is past due',
      body: emailLayout(`        <mj-text>We could not charge your saved card for the platform fees of <strong>{{tournamentTitle}}</strong> ({{amount}}).</mj-text>
        <mj-text>Until it is paid you cannot publish a tournament with an entry fee. Running the ones already published is not affected.</mj-text>
        <mj-button href="{{{billsUrl}}}">Pay now</mj-button>`),
    },
    push: {
      subject: 'Fee bill past due',
      body: 'We could not charge {{amount}} for {{tournamentTitle}}. Pay now to keep publishing.',
      deepLinkTpl: '/tournaments/{{tournamentId}}/manage',
    },
    inbox: {
      subject: 'Fee bill past due: {{tournamentTitle}}',
      body: 'We could not charge {{amount}}. Pay now to keep publishing priced tournaments.',
      deepLinkTpl: '/tournaments/{{tournamentId}}/manage',
    },
  },
  /* TASK-244d · `TRN-6`, `TRN-7`: a match's notices (PRD §12 q1370). */
  'events.tournament_result_to_confirm': {
    email: {
      subject: 'Confirm your score: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text>Your opponent reported <strong>{{matchLabel}}</strong> in <strong>{{divisionName}}</strong>: {{score}}.</mj-text>
        <mj-text>Confirm it or dispute it by {{confirmBy}}. After that it counts as reported.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Check the score</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: '{{matchLabel}}: {{score}}. Confirm or dispute by {{confirmBy}}.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Confirm your score: {{tournamentTitle}}',
      body: '{{matchLabel}} was reported as {{score}}. Confirm or dispute it by {{confirmBy}}.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_result_disputed': {
    email: {
      subject: 'A result needs your ruling: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text>The result of <strong>{{matchLabel}}</strong> in <strong>{{divisionName}}</strong> needs a director’s ruling.</mj-text>
        {{#if reason}}<mj-text>{{reason}}</mj-text>{{/if}}
        <mj-text>The matches that depend on it wait until you rule.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Rule on the result</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: '{{matchLabel}} needs a ruling.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Ruling needed: {{tournamentTitle}}',
      body: 'The result of {{matchLabel}} in {{divisionName}} needs a director’s ruling.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_result_final': {
    email: {
      subject: 'Result final: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text>The result of <strong>{{matchLabel}}</strong> in <strong>{{divisionName}}</strong> is final: {{score}}.</mj-text>
        <mj-text>{{how}}</mj-text>
        <mj-button href="{{{tournamentUrl}}}">See the draw</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: '{{matchLabel}}: {{score}} is final.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Result final: {{tournamentTitle}}',
      body: '{{matchLabel}}: {{score}} is final. {{how}}',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_match_scheduled': {
    email: {
      subject: 'Your match time: {{tournamentTitle}}',
      body: emailLayout(`        <mj-text><strong>{{matchLabel}}</strong> in <strong>{{divisionName}}</strong> is on <strong>{{courtLabel}}</strong> at <strong>{{scheduledAt}}</strong>.</mj-text>
        <mj-text>If the time changes again we will tell you.</mj-text>
        <mj-button href="{{{tournamentUrl}}}">Open the tournament</mj-button>`),
    },
    push: {
      subject: '{{tournamentTitle}}',
      body: '{{matchLabel}}: {{courtLabel}} at {{scheduledAt}}.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Match time: {{tournamentTitle}}',
      body: '{{matchLabel}} is on {{courtLabel}} at {{scheduledAt}}.',
      deepLinkTpl: PAGE,
    },
  },
  'events.tournament_match_called': {
    push: {
      subject: '{{tournamentTitle}}',
      body: '{{matchLabel}}: go to {{courtLabel}} now.',
      deepLinkTpl: PAGE,
    },
    inbox: {
      subject: 'Match called: {{tournamentTitle}}',
      body: '{{matchLabel}} is called to {{courtLabel}}.',
      deepLinkTpl: PAGE,
    },
  },
};
