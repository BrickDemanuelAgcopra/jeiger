/**
 * The English copy for TASK-247c's two venue-hold notices (`TRN-6`, `RST-7`;
 * PRD §12 q1417), fired by `modules/restaurant`'s `VenueTournamentHoldService`:
 *
 * - `business.tournament_hold_request` — a tournament asked the venue to keep a
 *   round's tee times or lanes; it opens the Tournament request thread;
 * - `events.tournament_venue_hold_decision` — the venue answered the person who
 *   asked; it opens the tournament's console, where the request is listed.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** The deep links are **paths with ids as variables**, never a URL in a
 * variable (q541: `DeepLinkTemplateSchema` reads such a row as having no link).
 * `startsAt`/`endsAt` arrive as ISO instants and are rendered as given, for the
 * reason `venue-copy.ts` records.
 */

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string, footer: string): string {
  return emailFrame(
    `${inner}`,
    `${footer} {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

const VENUE_FOOTER = 'You are receiving this because you manage {{businessName}} on {{siteName}}.';
const ORGANIZER_FOOTER = 'You are receiving this because you run a tournament on {{siteName}}.';

const THREAD = '/b/{{businessId}}/inbox/{{conversationId}}';
const CONSOLE = '/tournaments/{{tournamentId}}/manage';

export const TOURNAMENT_HOLD_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> =
  {
    'business.tournament_hold_request': {
      email: {
        subject: 'Tournament request: {{holdLabel}}',
        body: emailLayout(
          `        <mj-text>A tournament asks <strong>{{businessName}}</strong> to keep <strong>{{holdLabel}}</strong>.</mj-text>
        <mj-text>From {{startsAt}} to {{endsAt}}</mj-text>
        <mj-text>Accept or decline it under Bookings, Tournament requests.</mj-text>
        <mj-button href="{{deepLink}}">Open the request</mj-button>`,
          VENUE_FOOTER,
        ),
        deepLinkTpl: THREAD,
      },
      push: {
        subject: 'Tournament request for {{businessName}}',
        body: '{{holdLabel}} · from {{startsAt}}',
        deepLinkTpl: THREAD,
      },
      inbox: {
        subject: 'Tournament request: {{holdLabel}}',
        body: 'From {{startsAt}} to {{endsAt}}. Accept or decline it.',
        deepLinkTpl: THREAD,
      },
    },
    'events.tournament_venue_hold_decision': {
      email: {
        subject: '{{venueName}} answered about {{holdLabel}}',
        body: emailLayout(
          `        <mj-text><strong>{{venueName}}</strong> {{decision}} your request to keep <strong>{{holdLabel}}</strong>.</mj-text>
        <mj-text>{{detail}}</mj-text>
        <mj-button href="{{deepLink}}">Open the tournament</mj-button>`,
          ORGANIZER_FOOTER,
        ),
        deepLinkTpl: CONSOLE,
      },
      push: {
        subject: '{{venueName}} {{decision}}',
        body: '{{holdLabel}}',
        deepLinkTpl: CONSOLE,
      },
      inbox: {
        subject: '{{venueName}} {{decision}}',
        body: '{{holdLabel}} — {{detail}}',
        deepLinkTpl: CONSOLE,
      },
    },
  };
