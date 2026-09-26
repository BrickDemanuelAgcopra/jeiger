/**
 * Copy for a platform campaign (P90d · `CMS-1` §35 row 6; PRD §12 q731).
 *
 * The campaign's own title and body, nothing added but where it came from and
 * why the reader is getting it. Every email carries the unsubscribe link
 * (`emailLayout`), and following it withdraws marketing consent as well as the
 * channel (`PreferencesService.optOutOfChannel`).
 *
 * **No deep link.** There is no campaign page on any surface to open (PRD §12
 * q742), and a link to a path that answers nothing is q541's silent dead end;
 * the inbox copy carries the whole body instead, and a push opens the app.
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const MARKETING_FOOTER =
  'You are receiving this because you chose to hear about news and offers from {{siteName}}. You can change that in your notification settings.';

export const MARKETING_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'marketing.campaign': {
    email: {
      subject: '{{title}}',
      body: emailLayout(
        `        <mj-text font-size="18px" font-weight="700">{{title}}</mj-text>
        <mj-text>{{body}}</mj-text>`,
        MARKETING_FOOTER,
      ),
    },
    push: {
      subject: '{{title}}',
      body: '{{body}}',
    },
    inbox: {
      subject: '{{title}}',
      body: '{{body}}',
    },
  },
};
