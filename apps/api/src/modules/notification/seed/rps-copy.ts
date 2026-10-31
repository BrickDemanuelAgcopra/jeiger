/**
 * The English copy for the RPS family (`RPS-1`…`RPS-6`; PDD §9.1, §9.2, §12).
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires
 * the trigger.** P58 wrote the outage fallback; P60 writes the four the game
 * module fires — accepted, cycle opened, countdown, result — and the two P61's
 * accept/reject form will fire, whose payloads P60 declared (PRD §12 q344).
 *
 * ## Minutes, never a clock time
 *
 * The engine does not know a recipient's time zone, and "closes in 30 minutes"
 * is true wherever it is read. A clock time would be wrong for one of the two
 * players in most matches.
 *
 * ## Every live message carries the Play button
 *
 * `RPS_PLAY_DEEP_LINK_TEMPLATE` (`/play/{{gameId}}`) becomes
 * `https://jeiger.com/play/…` in an email or SMS and `jeiger://play/…` in a
 * push. The result and fallback link to the **event** instead: the match is
 * over, and what still needs the reader's attention is who pays.
 *
 * ## Saying what happened, rather than what was supposed to
 *
 * The fallback goes to two people who agreed to let a game decide who pays, and
 * tells them a game never happened. Three things therefore have to be in it and
 * all three are unpleasant: the match was **not** played, the cost is now split
 * **evenly**, and the event is going ahead regardless. Softening any of them
 * would leave somebody discovering their share at the restaurant.
 */

import { RPS_PLAY_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';

/** The one MJML frame every RPS email uses; `href` is the button's target. */
function rpsEmail(
  inner: string,
  button: { readonly label: string; readonly href?: string },
): string {
  return `<mjml>
  <mj-head>
    <mj-title>{{subject}}</mj-title>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="15px" line-height="24px" color="#1f2933" />
    </mj-attributes>
  </mj-head>
  <mj-body background-color="#f5f6f8">
    <mj-section background-color="#ffffff" padding="24px">
      <mj-column>
${inner}
        <mj-button href="${button.href ?? '{{deepLink}}'}" background-color="#ff5a1f" border-radius="8px">${button.label}</mj-button>
      </mj-column>
    </mj-section>
    <mj-section padding="0 24px 24px">
      <mj-column>
        <mj-text font-size="12px" color="#7b8794">You are receiving this because you are part of this event on {{siteName}}.</mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const PLAY = RPS_PLAY_DEEP_LINK_TEMPLATE;
const EVENT = '/events/{{eventId}}';
/** The in-app invitation form, which the session answers (P46). */
const INVITATION = '/events/{{eventId}}/invitation';

const ACCEPTED_SENTENCE =
  'Your Rock-Paper-Scissors match for {{eventTitle}} has started. It is best of {{bestOf}}, ' +
  'and the first pick window closes in {{minutesLeft}} minutes. A player who does not pick ' +
  'in time forfeits the round.';

const CYCLE_SENTENCE =
  'Round {{cycleNo}} of your match for {{eventTitle}} is open. {{scoreText}}. ' +
  'Pick within {{minutesLeft}} minutes, or the round goes to your opponent.';

const COUNTDOWN_SENTENCE =
  '{{minutesLeft}} minutes left to pick in round {{cycleNo}} of your match for {{eventTitle}}. ' +
  'If you do not pick, the round goes to your opponent.';

// TASK-211 (PRD §12 q1338): the 50/50 is a suggestion both people confirm.
const FALLBACK_SENTENCE =
  'We could not run your Rock-Paper-Scissors match, so we suggest splitting the cost of ' +
  '{{eventTitle}} evenly. Nothing is charged until both of you confirm.';

export const RPS_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  /*
   * P61: the challenge **is** the invitation under the RPS Challenge (q347), so
   * it carries what `new.event_invitation` carries — the time, the venue, the
   * product pictures (CS-4, PRD §7.1 step 4) and the link's expiry — and no
   * apportionment table, because nobody's share exists until the game decides.
   * Push and inbox open the in-app form, never the single-use link, for the
   * reason `invitation-copy.ts` gives.
   */
  'new.rps_challenge': {
    email: {
      subject: '{{challengerName}} challenged you to Rock-Paper-Scissors for {{eventTitle}}',
      body: rpsEmail(
        `        <mj-text>{{challengerName}} invited you to {{eventTitle}} and wants a game of Rock-Paper-Scissors to decide who pays: the loser covers the whole cost.</mj-text>
        <mj-text>Starts: {{startsAt}}{{#if venueName}}<br />Venue: {{venueName}}{{/if}}</mj-text>
{{#each products}}
        {{#if imageUrl}}<mj-image src="{{imageUrl}}" alt="{{name}}" width="280px" border-radius="8px" />{{/if}}
        <mj-text align="center" font-size="13px">{{name}}{{#if priceText}} · {{priceText}}{{/if}}</mj-text>
{{/each}}
        <mj-text>Accept to play, or decline and the date is cancelled. The link works once and expires {{expiresAt}}.</mj-text>`,
        { label: 'Answer the challenge', href: '{{{inviteUrl}}}' },
      ),
      deepLinkTpl: INVITATION,
    },
    sms: {
      body: '{{siteName}}: {{challengerName}} challenged you to Rock-Paper-Scissors for {{eventTitle}} ({{startsAt}}), loser pays. Answer here: {{{inviteUrl}}}',
    },
    push: {
      subject: 'Rock-Paper-Scissors challenge',
      body: '{{challengerName}} challenged you for {{eventTitle}}. Loser pays.',
      deepLinkTpl: INVITATION,
    },
    inbox: {
      subject: '{{challengerName}} challenged you for {{eventTitle}}',
      body: '{{eventTitle}} starts {{startsAt}}. The loser of a Rock-Paper-Scissors match pays for the date. Accept to play, or decline and the date is cancelled.',
      deepLinkTpl: INVITATION,
    },
  },
  'new.rps_accepted': {
    email: {
      subject: 'Your match for {{eventTitle}} has started',
      body: rpsEmail(`        <mj-text>${ACCEPTED_SENTENCE}</mj-text>`, { label: 'Play' }),
      deepLinkTpl: PLAY,
    },
    sms: {
      body: '{{siteName}}: your Rock-Paper-Scissors match for {{eventTitle}} has started. Pick within {{minutesLeft}} min: {{deepLink}}',
      deepLinkTpl: PLAY,
    },
    push: {
      subject: 'Your match has started',
      body: '{{eventTitle}}: pick within {{minutesLeft}} minutes. Tap Play.',
      deepLinkTpl: PLAY,
    },
    inbox: {
      subject: 'Your match for {{eventTitle}} has started',
      body: ACCEPTED_SENTENCE,
      deepLinkTpl: PLAY,
    },
  },
  'new.rps_declined': {
    email: {
      subject: '{{challengeeName}} declined your challenge: {{eventTitle}} is cancelled',
      body: rpsEmail(
        `        <mj-text>{{challengeeName}} declined your Rock-Paper-Scissors challenge, so {{eventTitle}} has been cancelled. Nobody has been charged.</mj-text>`,
        { label: 'See the event' },
      ),
      deepLinkTpl: EVENT,
    },
    sms: {
      body: '{{siteName}}: {{challengeeName}} declined your challenge. {{eventTitle}} is cancelled and nobody was charged.',
    },
    push: {
      subject: 'Challenge declined',
      body: '{{challengeeName}} declined. {{eventTitle}} is cancelled.',
      deepLinkTpl: EVENT,
    },
    inbox: {
      subject: '{{challengeeName}} declined your challenge',
      body: '{{eventTitle}} has been cancelled, and nobody has been charged.',
      deepLinkTpl: EVENT,
    },
  },
  'new.rps_cycle_opened': {
    email: {
      subject: 'Round {{cycleNo}} is open: {{eventTitle}}',
      body: rpsEmail(`        <mj-text>${CYCLE_SENTENCE}</mj-text>`, { label: 'Play' }),
      deepLinkTpl: PLAY,
    },
    sms: {
      body: '{{siteName}}: round {{cycleNo}} for {{eventTitle}} is open. {{scoreText}}. Pick within {{minutesLeft}} min: {{deepLink}}',
      deepLinkTpl: PLAY,
    },
    push: {
      subject: 'Round {{cycleNo}} is open',
      body: '{{scoreText}}. Pick within {{minutesLeft}} minutes.',
      deepLinkTpl: PLAY,
    },
    inbox: {
      subject: 'Round {{cycleNo}} is open: {{eventTitle}}',
      body: CYCLE_SENTENCE,
      deepLinkTpl: PLAY,
    },
  },
  'new.rps_countdown': {
    email: {
      subject: '{{minutesLeft}} minutes left to pick: {{eventTitle}}',
      body: rpsEmail(`        <mj-text>${COUNTDOWN_SENTENCE}</mj-text>`, { label: 'Pick now' }),
      deepLinkTpl: PLAY,
    },
    sms: {
      body: '{{siteName}}: {{minutesLeft}} min left to pick in round {{cycleNo}} ({{eventTitle}}). {{deepLink}}',
      deepLinkTpl: PLAY,
    },
    push: {
      subject: '{{minutesLeft}} min left to pick',
      body: 'Round {{cycleNo}} of {{eventTitle}} closes soon. Tap to pick.',
      deepLinkTpl: PLAY,
    },
  },
  'new.rps_result': {
    email: {
      subject: 'Your match for {{eventTitle}} is decided',
      body: rpsEmail(
        `        <mj-text>{{outcomeText}}</mj-text>
        <mj-text>Nothing is charged for {{eventTitle}} until the person who lost confirms.</mj-text>`,
        { label: 'See the event' },
      ),
      deepLinkTpl: EVENT,
    },
    push: {
      subject: 'Match decided',
      body: '{{outcomeText}}',
      deepLinkTpl: EVENT,
    },
    inbox: {
      subject: 'Your match for {{eventTitle}} is decided',
      body: '{{outcomeText}}',
      deepLinkTpl: EVENT,
    },
  },
  'new.rps_fallback': {
    email: {
      subject: 'Your match could not be played — confirm a 50/50 split for {{eventTitle}}',
      body: `<mjml>
  <mj-head>
    <mj-title>{{subject}}</mj-title>
    <mj-attributes>
      <mj-all font-family="Helvetica, Arial, sans-serif" />
      <mj-text font-size="15px" line-height="24px" color="#1f2933" />
    </mj-attributes>
  </mj-head>
  <mj-body background-color="#f5f6f8">
    <mj-section background-color="#ffffff" padding="24px">
      <mj-column>
        <mj-text>${FALLBACK_SENTENCE}</mj-text>
        <mj-text>Open the event to confirm the equal split. Nothing else about {{eventTitle}} has changed.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">See the event</mj-button>
      </mj-column>
    </mj-section>
    <mj-section padding="0 24px 24px">
      <mj-column>
        <mj-text font-size="12px" color="#7b8794">You are receiving this because you are part of this event on {{siteName}}.</mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`,
      deepLinkTpl: '/events/{{eventId}}',
    },
    push: {
      subject: 'Match not played — confirm a 50/50 split',
      body: 'Confirm an equal split for {{eventTitle}}. Nothing is charged until you both do.',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: 'Match not played — confirm a 50/50 split for {{eventTitle}}',
      body: FALLBACK_SENTENCE,
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
};
