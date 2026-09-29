/**
 * Copy for P99a's two AI receptionist notices (`AIP-1`):
 *
 * - `business.receptionist_link` — the SMS a caller asked for during a call
 *   (an appointment page; P99b adds a menu to order from). `{{{url}}}` is
 *   triple-braced because Handlebars would otherwise escape `&` in a query
 *   string for a channel that is not HTML (P97b's `{{{body}}}` rule);
 * - `business.receptionist_message` — to the business's owner, when the
 *   receptionist took a message or qualified a lead.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires
 * the trigger.** **No deep link yet**: the dashboard's call log is TASK-099c's,
 * and a link to a path nothing serves is q541's silent dead end — so the copy
 * names where to look instead (the `public-api-copy.ts` precedent).
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const FOOTER =
  'You are receiving this because {{businessName}} has the {{siteName}} AI receptionist.';

export const RECEPTIONIST_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.receptionist_link': {
    sms: {
      body: '{{businessName}}: {{label}} {{{url}}}',
    },
  },
  'business.receptionist_message': {
    email: {
      subject:
        '{{#if callerName}}{{callerName}} called {{businessName}}{{else}}A caller left {{businessName}} a message{{/if}}',
      body: emailLayout(
        `        <mj-text>The AI receptionist answered a call for <strong>{{businessName}}</strong> and {{#if callerName}}<strong>{{callerName}}</strong> {{/if}}{{outcome}}.</mj-text>
        <mj-text>Read the message and call them back from AI Receptionist ▸ Calls in your business dashboard.</mj-text>`,
        FOOTER,
      ),
    },
    push: {
      subject: 'New call message',
      body: '{{#if callerName}}{{callerName}}{{else}}A caller{{/if}} {{outcome}}.',
    },
    inbox: {
      subject: 'The receptionist took a message for {{businessName}}',
      body: '{{#if callerName}}{{callerName}}{{else}}A caller{{/if}} {{outcome}}. Open AI Receptionist ▸ Calls to call them back.',
    },
  },
};
