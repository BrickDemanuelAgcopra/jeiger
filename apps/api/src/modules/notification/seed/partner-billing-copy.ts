/**
 * Copy for P106b's partner billing notice (`MON-3`), to a business's partner
 * billing member:
 *
 * - `business.partner_payment_failed` — a Certified Partner Program statement
 *   could not be charged, so the `certified` badge and new referred jobs stop
 *   until it is paid by hand.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** `amount` arrives formatted by the API and `month` as `YYYY-MM`.
 * **No deep link**: the dashboard's partner screens are TASK-106g's, and a link
 * to a path nothing serves is q541's silent dead end — so the copy names where
 * to go instead of linking to it.
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const FOOTER =
  'You are receiving this because you pay for {{businessName}}’s membership of a {{siteName}} certified partner program.';

export const PARTNER_BILLING_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> =
  {
    'business.partner_payment_failed': {
      email: {
        subject: 'We could not charge {{amount}} for {{programName}}',
        body: emailLayout(
          `        <mj-text>We could not take <strong>{{amount}}</strong> for {{businessName}}’s {{month}} statement in <strong>{{programName}}</strong>.</mj-text>
        <mj-text>Until it is paid, {{businessName}} does not show the certified badge and receives no new referred jobs. Pay it from the Certified Partner section of your business dashboard.</mj-text>`,
          FOOTER,
        ),
      },
      push: {
        subject: 'Certified partner payment failed',
        body: 'We could not charge {{amount}} for {{programName}}. Pay the statement to restore your badge and referrals.',
      },
      inbox: {
        subject: 'Payment failed for {{programName}}',
        body: 'We could not charge {{amount}} for {{businessName}}’s {{month}} statement. The certified badge and new referrals are paused until it is paid in the Certified Partner section.',
      },
    },
  };
