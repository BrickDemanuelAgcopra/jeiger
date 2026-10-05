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
 *
 * P106e · the email carries the two sponsored slots (`ads.top`, `ads.bottom`);
 * push and inbox never do. A database seeded before P106e gets the new copy
 * from `MarketingEmailAdCopy` unless an administrator has saved the row.
 */

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

/**
 * P106e · an email ad slot (ADR-166 §4). The trigger supplies `ads` with both
 * positions; a position nobody bought renders nothing. The outer
 * `{{#if ads}}` is for the release before P106e, which sends no `ads`: strict
 * Handlebars throws on `ads.top` when `ads` is missing, but not on `ads`
 * itself, so a rollback still renders the newsletter. Labelled, and linked to
 * the promoted page on JEIGER (q503).
 */
function sponsored(position: 'top' | 'bottom'): string {
  const unit = `ads.${position}`;
  return `        {{#if ads}}{{#if ${unit}.shown}}
        <mj-text font-size="12px" color="#7b8794" padding-bottom="0">Sponsored</mj-text>
        <mj-text><a href="{{${unit}.url}}">{{${unit}.headline}}</a>{{#if ${unit}.body}}<br />{{${unit}.body}}{{/if}}</mj-text>
        <mj-divider border-width="1px" border-color="#e4e7eb" />
        {{/if}}{{/if}}`;
}

const MARKETING_FOOTER =
  'You are receiving this because you chose to hear about news and offers from {{siteName}}. You can change that in your notification settings.';

export const MARKETING_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'marketing.campaign': {
    email: {
      subject: '{{title}}',
      body: emailLayout(
        `${sponsored('top')}
        <mj-text font-size="18px" font-weight="700">{{title}}</mj-text>
        <mj-text>{{body}}</mj-text>
${sponsored('bottom')}`,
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
