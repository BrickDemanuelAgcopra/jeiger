/**
 * The English copy for P80's Request-a-Quote and appointment triggers
 * (`SVC-1`; feature map §21, §32 "Business: lead, quote reply"):
 *
 * - `business.lead` — a project reached the business, sent directly or taken
 *   from Nearby Jobs (`source` is the sentence fragment saying which);
 * - `business.quote_reply` — the consumer hired the business or chose another;
 * - `business.quote_received` — the consumer's notice that a business quoted;
 * - `business.lead_update` — the consumer broadcast an update, cancelled or
 *   hired elsewhere; `update` is the sentence the API composed;
 * - `business.appointment_requested` / `business.appointment_update`.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** No price is ever in a notice — the quote is in the app, beside the
 * others it is compared with. Times are ISO instants: the engine does not know
 * the recipient's zone (the P60 rule), and the apps format the deep-linked page.
 */

import { DASHBOARD_DEEP_LINK_TEMPLATES, SERVICES_CONSUMER_PATH_TEMPLATES } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string, footer: string): string {
  return emailFrame(
    `${inner}`,
    `${footer} {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

const BUSINESS_FOOTER =
  'You are receiving this because you work {{businessName}}’s inbox on {{siteName}}.';
const CONSUMER_FOOTER = 'You are receiving this because you asked for quotes on {{siteName}}.';

function button(label: string): string {
  return `        <mj-button href="{{deepLink}}">${label}</mj-button>`;
}

export const SERVICES_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.lead': {
    email: {
      subject: 'New quote request: {{projectTitle}}',
      body: emailLayout(
        `        <mj-text>{{businessName}} has a new Request a Quote lead{{#if source}} {{source}}{{/if}}: <strong>{{projectTitle}}</strong>, in {{locationLabel}}.</mj-text>
        <mj-text>Customers compare how quickly businesses answer.</mj-text>
${button('Open the lead')}`,
        BUSINESS_FOOTER,
      ),
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
    push: {
      subject: 'New quote request',
      body: '{{projectTitle}} · {{locationLabel}}',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
    inbox: {
      subject: 'New quote request: {{projectTitle}}',
      body: 'A new lead for {{businessName}}{{#if source}} {{source}}{{/if}}, in {{locationLabel}}.',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
  },
  'business.quote_reply': {
    email: {
      subject:
        '{{#if hired}}You were hired for {{projectTitle}}{{else}}{{projectTitle}} went to another business{{/if}}',
      body: emailLayout(
        `        {{#if hired}}<mj-text>The customer chose <strong>{{businessName}}</strong> for <strong>{{projectTitle}}</strong>. Agree the details with them in the conversation.</mj-text>{{else}}<mj-text>The customer chose another business for <strong>{{projectTitle}}</strong>. Thank you for answering.</mj-text>{{/if}}
${button('Open the lead')}`,
        BUSINESS_FOOTER,
      ),
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
    push: {
      subject: '{{#if hired}}You were hired{{else}}A project went elsewhere{{/if}}',
      body: '{{projectTitle}}',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
    inbox: {
      subject:
        '{{#if hired}}You were hired for {{projectTitle}}{{else}}{{projectTitle}} went to another business{{/if}}',
      body: '{{#if hired}}The customer chose {{businessName}}.{{else}}The customer chose another business.{{/if}}',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
  },
  'business.quote_received': {
    email: {
      subject: '{{businessName}} sent you a quote',
      body: emailLayout(
        `        <mj-text><strong>{{businessName}}</strong> answered your project <strong>{{projectTitle}}</strong> with a quote.</mj-text>
        <mj-text>Compare it with the others side by side, then message or hire.</mj-text>
${button('Compare quotes')}`,
        CONSUMER_FOOTER,
      ),
      deepLinkTpl: SERVICES_CONSUMER_PATH_TEMPLATES.project,
    },
    push: {
      subject: 'New quote',
      body: '{{businessName}} · {{projectTitle}}',
      deepLinkTpl: SERVICES_CONSUMER_PATH_TEMPLATES.project,
    },
    inbox: {
      subject: '{{businessName}} sent you a quote',
      body: 'For {{projectTitle}}. Compare it with the others.',
      deepLinkTpl: SERVICES_CONSUMER_PATH_TEMPLATES.project,
    },
  },
  'business.lead_update': {
    email: {
      subject: 'Update on {{projectTitle}}',
      body: emailLayout(
        `        <mj-text><strong>{{projectTitle}}</strong>: {{update}}</mj-text>
${button('Open the lead')}`,
        BUSINESS_FOOTER,
      ),
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
    push: {
      subject: 'Update on {{projectTitle}}',
      body: '{{update}}',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
    inbox: {
      subject: 'Update on {{projectTitle}}',
      body: '{{update}}',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.lead,
    },
  },
  'business.appointment_requested': {
    email: {
      subject: 'Appointment request for {{businessName}}',
      body: emailLayout(
        `        <mj-text>Somebody asked {{businessName}} for an appointment starting <strong>{{startsAt}}</strong>.</mj-text>
        <mj-text>Confirm it or decline it; the slot is held until you do.</mj-text>
${button('Review the request')}`,
        BUSINESS_FOOTER,
      ),
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.appointments,
    },
    push: {
      subject: 'Appointment request',
      body: 'Starting {{startsAt}}',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.appointments,
    },
    inbox: {
      subject: 'Appointment request for {{businessName}}',
      body: 'Starting {{startsAt}}. Confirm or decline it.',
      deepLinkTpl: DASHBOARD_DEEP_LINK_TEMPLATES.appointments,
    },
  },
  'business.appointment_update': {
    email: {
      subject: 'Your appointment with {{businessName}} was {{decision}}',
      body: emailLayout(
        `        <mj-text>The appointment with <strong>{{businessName}}</strong> starting {{startsAt}} was <strong>{{decision}}</strong>.</mj-text>
${button('Open the appointment')}`,
        'You are receiving this because of an appointment made on {{siteName}}.',
      ),
      // The customer's own page or the business's list, whichever side is told.
      deepLinkTpl: '/{{appointmentPath}}',
    },
    push: {
      subject: 'Appointment {{decision}}',
      body: '{{businessName}} · {{startsAt}}',
      deepLinkTpl: '/{{appointmentPath}}',
    },
    inbox: {
      subject: 'Appointment {{decision}}',
      body: 'The appointment with {{businessName}} starting {{startsAt}} was {{decision}}.',
      deepLinkTpl: '/{{appointmentPath}}',
    },
  },
};
