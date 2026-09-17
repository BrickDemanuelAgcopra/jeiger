/**
 * The English copy for the outage fallback P58 fires from `modules/game`
 * (`RPS-5`, `RPS-6`; PDD §9.2; PRD §12 q335).
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires
 * the trigger.** P58 fires exactly one of the seven RPS keys — the other six
 * belong to P60 and P61 and stay placeholders until those prompts write them.
 *
 * ## Saying what happened, rather than what was supposed to
 *
 * This message goes to two people who agreed to let a game decide who pays, and
 * tells them a game never happened. Three things therefore have to be in it and
 * all three are unpleasant: the match was **not** played, the cost is now split
 * **evenly**, and the event is going ahead regardless. Softening any of them
 * would leave somebody discovering their share at the restaurant.
 *
 * It carries no deep link to the game — there is nothing there any more — and
 * links to the event, which is the thing that still needs their attention.
 */

import type { AccountCopy } from './account-copy.js';

const FALLBACK_SENTENCE =
  'We could not run your Rock-Paper-Scissors match, so the cost of {{eventTitle}} ' +
  'is being split evenly between you. The event is going ahead as planned.';

export const RPS_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'new.rps_fallback': {
    email: {
      subject: 'Your match could not be played — {{eventTitle}} is now a 50/50 split',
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
        <mj-text>Each of you pays half. Nothing else about {{eventTitle}} has changed.</mj-text>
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
      subject: 'Match not played — cost split 50/50',
      body: '{{eventTitle}} is going ahead, and you each pay half.',
      deepLinkTpl: '/events/{{eventId}}',
    },
    inbox: {
      subject: 'Match not played — {{eventTitle}} is a 50/50 split',
      body: FALLBACK_SENTENCE,
      deepLinkTpl: '/events/{{eventId}}',
    },
  },
};
