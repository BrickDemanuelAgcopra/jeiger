/**
 * The English copy for TASK-282's two notices (`EVT-26`; PRD §12 q1494), fired
 * by `modules/restaurant`'s `VenueManualPaymentService`:
 *
 * - `business.venue_payment_proof` — an organizer paid the venue's QR and sent
 *   the reference, the amount and a receipt; the team checks its own wallet or
 *   bank history (never the picture alone) and answers on the booking page.
 * - `events.venue_payment_decision` — the venue answered or nobody answered in
 *   time: `received` or `lapsed` is a non-empty string, neither means "not
 *   received" (no comparison helper is registered).
 *
 * The deep link is a **path with the ids as variables**, never a URL in a
 * variable (q541). Instants and amounts arrive already written.
 */

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string, footer: string): string {
  return emailFrame(
    `${inner}`,
    `${footer} {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

const BUSINESS_FOOTER =
  'You are receiving this because you manage {{businessName}} on {{siteName}}.';
const ORGANIZER_FOOTER = 'You are receiving this because you organized an event on {{siteName}}.';

/** The business dashboard's booking page, where Received / Not received are. */
const BOOKING_PAGE = '/b/{{businessId}}/bookings/{{bookingId}}';
/** The event's edit page, where the payment panel is. */
const EVENT_EDIT = '/events/{{eventId}}/edit';

export const VENUE_MANUAL_PAYMENT_COPY: Readonly<
  Record<string, Readonly<Record<string, AccountCopy>>>
> = {
  'business.venue_payment_proof': {
    email: {
      subject: 'Payment sent for {{eventTitle}}: please confirm',
      body: emailLayout(
        `        <mj-text>An organizer paid <strong>{{businessName}}</strong> {{amount}} by QR for <strong>{{eventTitle}}</strong> ({{slotStart}}), reference <strong>{{reference}}</strong>.</mj-text>
        <mj-text>Open your GCash, Maya or bank app and check that this payment arrived. Do not rely on the receipt picture alone. Then answer Received or Not received on the booking before {{confirmBy}}, or the booking lapses.</mj-text>
        <mj-button href="{{deepLink}}">Confirm the payment</mj-button>`,
        BUSINESS_FOOTER,
      ),
      deepLinkTpl: BOOKING_PAGE,
    },
    push: {
      subject: 'Confirm a QR payment',
      body: '{{amount}} for {{eventTitle}}, reference {{reference}}. Check your wallet, then confirm.',
      deepLinkTpl: BOOKING_PAGE,
    },
    inbox: {
      subject: 'Confirm a QR payment: {{eventTitle}}',
      body: '{{amount}}, reference {{reference}}. Check your wallet or bank history and answer before {{confirmBy}}.',
      deepLinkTpl: BOOKING_PAGE,
    },
  },
  'events.venue_payment_decision': {
    email: {
      subject:
        '{{#if received}}{{venueName}} confirmed your payment{{else}}Your payment to {{venueName}} was not confirmed{{/if}}',
      body: emailLayout(
        `        <mj-text>{{#if received}}<strong>{{venueName}}</strong> confirmed your payment of {{amount}} (reference {{reference}}) for <strong>{{eventTitle}}</strong>. Your courts are booked.{{else}}{{#if lapsed}}<strong>{{venueName}}</strong> did not confirm your payment of {{amount}} (reference {{reference}}) for <strong>{{eventTitle}}</strong> in time, so the booking lapsed. If the money left your account, contact the venue.{{else}}<strong>{{venueName}}</strong> did not find your payment of {{amount}} (reference {{reference}}) for <strong>{{eventTitle}}</strong>, so the booking was released. If the money left your account, contact the venue.{{/if}}{{/if}}</mj-text>
        <mj-button href="{{deepLink}}">Open the event</mj-button>`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: EVENT_EDIT,
    },
    push: {
      subject: '{{#if received}}Payment confirmed{{else}}Payment not confirmed{{/if}}',
      body: '{{venueName}} · {{eventTitle}} · {{amount}}',
      deepLinkTpl: EVENT_EDIT,
    },
    inbox: {
      subject:
        '{{#if received}}Payment confirmed{{else}}Payment not confirmed{{/if}}: {{eventTitle}}',
      body: '{{venueName}}, {{amount}}, reference {{reference}}.',
      deepLinkTpl: EVENT_EDIT,
    },
  },
};
