/**
 * What a business's own members are told as it happens (TASK-309 · `BIZ-14`):
 * a customer's message, a gift bought, a guest's reservation, a party joining
 * the line.
 *
 * None of them carries the message, the gift's code or the guest's name: a job
 * is stored in Redis and logged, and the dashboard shows all three to whoever
 * may read them. `startsAt` is an ISO instant, rendered as given for the reason
 * `venue-copy.ts` records.
 */

import { DASHBOARD_DEEP_LINK_TEMPLATES } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string, button: string): string {
  return emailFrame(
    `${inner}
        <mj-button href="{{deepLink}}">${button}</mj-button>`,
    `You are receiving this because you work at a business on {{siteName}}. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

export const BUSINESS_STAFF_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> =
  {
    'business.message': {
      email: {
        subject: 'New message from a customer',
        body: emailLayout(
          `        <mj-text>A customer sent your business a message on {{siteName}}.</mj-text>`,
          'Read and reply',
        ),
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.thread,
      },
      push: {
        subject: 'New message',
        body: 'A customer sent your business a message.',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.thread,
      },
      inbox: {
        subject: 'New message from a customer',
        body: 'Read it and reply from the business inbox.',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.thread,
      },
    },
    'business.gift_purchased': {
      email: {
        subject: 'Gift sold: {{productName}}',
        body: emailLayout(
          `        <mj-text>Somebody bought <strong>{{productName}}</strong> from <strong>{{businessName}}</strong> as a gift.</mj-text>
        <mj-text>The person who receives it will show you a code. Redeem it to be paid.</mj-text>`,
          'See your gifts',
        ),
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.gifts,
      },
      push: {
        subject: 'Gift sold at {{businessName}}',
        body: '{{productName}}',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.gifts,
      },
      inbox: {
        subject: 'Gift sold: {{productName}}',
        body: 'Redeem the code when the recipient shows it at {{businessName}}.',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.gifts,
      },
    },
    'business.guest_reservation': {
      email: {
        subject: '{{change}} at {{businessName}}',
        body: emailLayout(
          `        <mj-text>{{change}} at <strong>{{businessName}}</strong>: party of {{partySize}}, {{startsAt}}.</mj-text>`,
          'Open reservations',
        ),
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.reservations,
      },
      push: {
        subject: '{{change}} at {{businessName}}',
        body: 'Party of {{partySize}}, {{startsAt}}',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.reservations,
      },
      inbox: {
        subject: '{{change}} at {{businessName}}',
        body: 'Party of {{partySize}}, {{startsAt}}.',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.reservations,
      },
    },
    'business.guest_waitlist': {
      push: {
        subject: 'New party on the waitlist',
        body: '{{businessName}} · party of {{partySize}}',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.waitlist,
      },
      inbox: {
        subject: 'New party on the waitlist at {{businessName}}',
        body: 'Party of {{partySize}}.',
        deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.waitlist,
      },
    },
  };
