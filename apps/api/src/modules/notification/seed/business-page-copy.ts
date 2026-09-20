/**
 * Copy for the business post notice (P82 · `PAGE-1`; feature map §25 row 2).
 *
 * One template, four channels — and only two of them will actually send today.
 *
 * **`email` is catalogued and will refuse.** PRD §12 q247: the engine sends
 * email and SMS only to addresses the *trigger* supplies, and no port resolves
 * an account's own address for another module. The promotion addresses
 * `{ userId }` recipients, so push and inbox go out and the dispatcher writes a
 * `no_address` refusal for the email. Written anyway, because §25 asks for an
 * "email promotion" and the day q247 is answered this needs no deploy.
 *
 * **No SMS.** A business posting its daily special is not worth a text message,
 * and §32's Business family reserves SMS for the things a guest is waiting on
 * (a table, a booking). The catalogue does not list it, so no row exists and
 * nothing can be switched on by accident.
 *
 * `deepLinkTpl` is `BUSINESS_POST_DEEP_LINK_TEMPLATE` — a **path with the ids
 * in it**, not a variable holding a URL, which `DeepLinkTemplateSchema` reads
 * as *no link at all* (PRD §12 q541, and the state sixty-eight seeded rows are
 * already in). It lives in `@jeiger/contracts` beside `businessPostPath`, so
 * the copy, `apps/web`'s route and the phone's deep link cannot drift.
 */

import { BUSINESS_POST_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const FOLLOWER_FOOTER =
  'You are receiving this because you follow {{businessName}} on {{siteName}}.';

export const BUSINESS_PAGE_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.post_published': {
    email: {
      subject: '{{businessName}}: {{title}}',
      body: emailLayout(
        `        <mj-text><strong>{{businessName}}</strong> posted an update.</mj-text>
        <mj-text><strong>{{title}}</strong></mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Read it</mj-button>`,
        FOLLOWER_FOOTER,
      ),
      deepLinkTpl: BUSINESS_POST_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: '{{businessName}}',
      body: '{{title}}',
      deepLinkTpl: BUSINESS_POST_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: '{{businessName}} posted an update',
      body: '{{title}}',
      deepLinkTpl: BUSINESS_POST_DEEP_LINK_TEMPLATE,
    },
  },
};
