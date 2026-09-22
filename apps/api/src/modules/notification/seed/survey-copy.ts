/**
 * The English copy for P85d's guest experience survey (`REV-3`; feature map
 * §16 row 8, §32).
 *
 * One trigger, `business.guest_survey`, and **two channels**. The row names SMS
 * delivery; email is here because a guest who gave an address and no usable
 * number would otherwise be asked nothing. There is no push and no inbox copy:
 * the link is the credential, and the two things a push could carry are both
 * wrong — a token in an `inbox_items` row (which `settlement-copy.ts` exists to
 * avoid) or a deep link to a signed-in page, which does not exist because the
 * person who ate the meal is often not the account that booked the table.
 *
 * `{{{surveyUrl}}}` is **triple-stashed**, the rule P46 wrote down: Handlebars
 * escapes `=` to `&#x3D;` and a text message does not survive it.
 *
 * `{{visitedAt}}` is an ISO instant — the engine does not know the recipient's
 * zone (the P60 rule) — and it is deliberately the only fact about the booking
 * in the message. A survey text that recited a party size and a table number
 * would be a message about somebody's evening sent to whatever number is on the
 * row.
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const GUEST_FOOTER = 'You are receiving this because you dined at {{businessName}}.';

export const SURVEY_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.guest_survey': {
    sms: {
      body: '{{siteName}}: how was your visit to {{businessName}}? It takes a minute: {{{surveyUrl}}}',
    },
    email: {
      subject: 'How was your visit to {{businessName}}?',
      body: emailLayout(
        `        <mj-text>Thank you for dining with {{businessName}}.</mj-text>
        <mj-text>If you have a minute, tell them how it went — the food, the drinks, the service and the team. It is four questions and a box for anything else.</mj-text>
        <mj-button href="{{{surveyUrl}}}" background-color="#ff5a1f" border-radius="8px">Answer the survey</mj-button>
        <mj-text font-size="13px" color="#7b8794">Your answers go to {{businessName}} alongside your booking of {{visitedAt}}.</mj-text>`,
        GUEST_FOOTER,
      ),
    },
  },
};
