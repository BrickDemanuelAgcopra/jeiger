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

import type { AccountCopy } from './account-copy.js';

function emailLayout(inner: string, footer: string): string {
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
          ${footer}
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const BUSINESS_FOOTER =
  'You are receiving this because you work {{businessName}}’s inbox on {{siteName}}.';
const CONSUMER_FOOTER = 'You are receiving this because you asked for quotes on {{siteName}}.';

function button(label: string): string {
  return `        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">${label}</mj-button>`;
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
      deepLinkTpl: '{{leadUrl}}',
    },
    push: {
      subject: 'New quote request',
      body: '{{projectTitle}} · {{locationLabel}}',
      deepLinkTpl: '{{leadUrl}}',
    },
    inbox: {
      subject: 'New quote request: {{projectTitle}}',
      body: 'A new lead for {{businessName}}{{#if source}} {{source}}{{/if}}, in {{locationLabel}}.',
      deepLinkTpl: '{{leadUrl}}',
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
      deepLinkTpl: '{{leadUrl}}',
    },
    push: {
      subject: '{{#if hired}}You were hired{{else}}A project went elsewhere{{/if}}',
      body: '{{projectTitle}}',
      deepLinkTpl: '{{leadUrl}}',
    },
    inbox: {
      subject:
        '{{#if hired}}You were hired for {{projectTitle}}{{else}}{{projectTitle}} went to another business{{/if}}',
      body: '{{#if hired}}The customer chose {{businessName}}.{{else}}The customer chose another business.{{/if}}',
      deepLinkTpl: '{{leadUrl}}',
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
      deepLinkTpl: '{{projectUrl}}',
    },
    push: {
      subject: 'New quote',
      body: '{{businessName}} · {{projectTitle}}',
      deepLinkTpl: '{{projectUrl}}',
    },
    inbox: {
      subject: '{{businessName}} sent you a quote',
      body: 'For {{projectTitle}}. Compare it with the others.',
      deepLinkTpl: '{{projectUrl}}',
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
      deepLinkTpl: '{{leadUrl}}',
    },
    push: {
      subject: 'Update on {{projectTitle}}',
      body: '{{update}}',
      deepLinkTpl: '{{leadUrl}}',
    },
    inbox: {
      subject: 'Update on {{projectTitle}}',
      body: '{{update}}',
      deepLinkTpl: '{{leadUrl}}',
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
      deepLinkTpl: '{{appointmentsUrl}}',
    },
    push: {
      subject: 'Appointment request',
      body: 'Starting {{startsAt}}',
      deepLinkTpl: '{{appointmentsUrl}}',
    },
    inbox: {
      subject: 'Appointment request for {{businessName}}',
      body: 'Starting {{startsAt}}. Confirm or decline it.',
      deepLinkTpl: '{{appointmentsUrl}}',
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
      deepLinkTpl: '{{appointmentUrl}}',
    },
    push: {
      subject: 'Appointment {{decision}}',
      body: '{{businessName}} · {{startsAt}}',
      deepLinkTpl: '{{appointmentUrl}}',
    },
    inbox: {
      subject: 'Appointment {{decision}}',
      body: 'The appointment with {{businessName}} starting {{startsAt}} was {{decision}}.',
      deepLinkTpl: '{{appointmentUrl}}',
    },
  },
};
