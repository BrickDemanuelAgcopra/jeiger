/**
 * Copy for P91b's two public API notices (`MON-3`), both to a business's API
 * billing member:
 *
 * - `business.api_payment_failed` — a closed month could not be charged, and
 *   the application's calls are refused (402) until it is paid by hand;
 * - `business.api_usage_alert` — an application reached a share of its tier's
 *   included calls this month (`public_api.usage_alert_percents`).
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** `amount` arrives formatted by the API and `month` as `YYYY-MM`.
 * **No deep link**: the developer portal's screens are TASK-093's, and a link to
 * a path nothing serves is q541's silent dead end — so the copy names where to
 * go instead of linking to it.
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const FOOTER =
  'You are receiving this because you pay for {{businessName}}’s use of the {{siteName}} API.';

export const PUBLIC_API_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.api_payment_failed': {
    email: {
      subject: 'We could not charge {{amount}} for {{applicationName}}',
      body: emailLayout(
        `        <mj-text>We could not take <strong>{{amount}}</strong> for {{businessName}}’s use of the API in {{month}} (application <strong>{{applicationName}}</strong>).</mj-text>
        <mj-text>Its API calls are refused until the invoice is paid. Pay it from the Developer section of your business dashboard.</mj-text>`,
        FOOTER,
      ),
    },
    push: {
      subject: 'API calls paused',
      body: 'We could not charge {{amount}} for {{applicationName}}. Pay the invoice to resume its calls.',
    },
    inbox: {
      subject: 'API calls paused for {{applicationName}}',
      body: 'We could not charge {{amount}} for {{businessName}}’s API use in {{month}}. Calls from {{applicationName}} are refused until the invoice is paid in the Developer section.',
    },
  },
  'business.api_usage_alert': {
    email: {
      subject: '{{applicationName}} has used {{percent}}% of its API calls',
      body: emailLayout(
        `        <mj-text><strong>{{applicationName}}</strong> has made {{calls}} of the {{includedCalls}} calls its tier includes in {{month}} ({{percent}}%).</mj-text>
        <mj-text>Calls past the allowance are billed as overage at the end of the month. You can see its usage in the Developer section of your business dashboard.</mj-text>`,
        FOOTER,
      ),
    },
    push: {
      subject: 'API usage at {{percent}}%',
      body: '{{applicationName}} has made {{calls}} of {{includedCalls}} included calls this month.',
    },
    inbox: {
      subject: '{{applicationName}} is at {{percent}}% of its API calls',
      body: '{{applicationName}} has made {{calls}} of the {{includedCalls}} calls included in {{month}}. Calls past the allowance are billed as overage.',
    },
  },
};
