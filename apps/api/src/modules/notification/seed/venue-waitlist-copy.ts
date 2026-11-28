/**
 * The English copy for TASK-243n's one notice (`RST-6`; PRD §12 q1462), fired by
 * `modules/restaurant`'s `VenueWaitlistService`:
 *
 * - `events.venue_waitlist_offer` — lanes came free for the organizer's event
 *   and are held for them for `claimMinutes`; once per offer.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** The deep link is a **path with the id as a variable**, never a URL
 * in a variable (q541). `slotStart` and `offerExpiresAt` arrive as ISO instants
 * and are rendered as given, for the reason `venue-copy.ts` records.
 */

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string, footer: string): string {
  return emailFrame(
    `${inner}`,
    `${footer} {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

const ORGANIZER_FOOTER = 'You are receiving this because you organized an event on {{siteName}}.';

/** The event's edit page, where the waitlist card has Claim. */
const EVENT_EDIT = '/events/{{eventId}}/edit';

export const VENUE_WAITLIST_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> =
  {
    'events.venue_waitlist_offer': {
      email: {
        subject: 'Lanes are free at {{venueName}} for {{eventTitle}}',
        body: emailLayout(
          `        <mj-text>Lanes came free at <strong>{{venueName}}</strong> for <strong>{{eventTitle}}</strong> ({{slotStart}}).</mj-text>
        <mj-text>They are held for you for {{claimMinutes}} minutes, until {{offerExpiresAt}}. Claim them to keep them; otherwise they go to the next in line.</mj-text>
        <mj-button href="{{deepLink}}">Claim the lanes</mj-button>`,
          ORGANIZER_FOOTER,
        ),
        deepLinkTpl: EVENT_EDIT,
      },
      push: {
        subject: 'Lanes free at {{venueName}}',
        body: 'Held for {{eventTitle}} for {{claimMinutes}} minutes. Claim them now.',
        deepLinkTpl: EVENT_EDIT,
      },
      inbox: {
        subject: 'Lanes free at {{venueName}}',
        body: 'Held for {{eventTitle}} until {{offerExpiresAt}}. Claim them before they pass to the next in line.',
        deepLinkTpl: EVENT_EDIT,
      },
    },
  };
