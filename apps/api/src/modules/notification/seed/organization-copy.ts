/**
 * Copy for P101b's routed-lead notice (`ADS-3`; ADR-142):
 * `business.lead_routed` — to the account an organization's routing rules
 * picked to handle a new lead at one of its locations.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires
 * the trigger.** **No deep link**, for the receptionist notice's reason
 * (q834): the lead's screens are on the business dashboard's origin, which
 * neither the phone nor the consumer web serves. The copy names where to look.
 * `{{source}}` is the service's own word for the kind of lead.
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const FOOTER =
  'You are receiving this because {{organizationName}} routes leads to you on {{siteName}}.';

export const ORGANIZATION_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.lead_routed': {
    email: {
      subject: 'A new {{source}} for {{businessName}} is yours',
      body: emailLayout(
        `        <mj-text><strong>{{organizationName}}</strong> routed a new {{source}} at <strong>{{businessName}}</strong> to you{{#if ruleName}} (rule “{{ruleName}}”){{/if}}.</mj-text>
        <mj-text>Open {{businessName}}'s Inbox in your business dashboard to answer it.</mj-text>`,
        FOOTER,
      ),
    },
    push: {
      subject: 'New lead for you',
      body: 'A new {{source}} at {{businessName}} was routed to you.',
    },
    inbox: {
      subject: 'A {{source}} at {{businessName}} was routed to you',
      body: "{{organizationName}} routed it to you. Open {{businessName}}'s Inbox in the business dashboard to answer it.",
    },
  },
};
