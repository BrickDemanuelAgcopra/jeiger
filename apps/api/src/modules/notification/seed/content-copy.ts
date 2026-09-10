/**
 * The English copy for the three Reviews & content templates P22 fires
 * (`REV-1`, `COL-1`, feature map §16, §18, §32).
 *
 * `account-copy.ts` states the rule this file follows: **copy ships with the
 * prompt that fires the trigger.** Every other key in the family is seeded as
 * an empty, disabled row because the feature that would send it does not exist
 * yet; these three are fired by `ReviewService` and `CollectionService` today.
 *
 * **The MJML shell is deliberately not shared with `account-copy.ts` or
 * `business-copy.ts`**, for the reason the latter records: importing one would
 * make a change to the account frame a change to this one, which is exactly the
 * coupling a template system exists to avoid. The three are similar today
 * because the brand is one brand — and when it stops being, what changes is the
 * copy an administrator edits, not this file.
 *
 * **None of the three is transactional**, and the footer says so. Being told
 * that somebody gave your listing three stars is exactly the kind of message a
 * person is entitled to mute, and the catalogue marks only the Account family
 * as ignoring a preference.
 *
 * `reviews_content.reply` has no `email` row, and that is the catalogue's
 * decision rather than an omission: feature map §32 lists "reply" among the
 * push-and-inbox nudges, and an owner answering a review is not something worth
 * an inbox message in a mail client.
 *
 * **`deepLinkTpl` carries the *path* and the body links to `{{deepLink}}`.**
 * The trigger supplies `reviewUrl` / `collectionUrl` as a site-relative path;
 * `DispatchProcessor` renders the template, checks it against
 * `DeepLinkTemplateSchema` and turns it into both an absolute web URL
 * (`{{deepLink}}`) and a `jeiger://` one. An `href` pointing straight at the
 * relative variable would be a dead link in a mail client — the arrangement
 * `account.registration` already uses.
 */

import type { AccountCopy } from './account-copy.js';

function emailLayout(inner: string): string {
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
          You are receiving this because of something you follow or manage on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const CONTENT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'reviews_content.new_review': {
    email: {
      subject: 'New review for {{entityName}}',
      body: emailLayout(`        <mj-text>{{reviewerName}} left a {{rating}} review of <strong>{{entityName}}</strong>.</mj-text>
        <mj-text>You can read it, and reply publicly or privately, from your dashboard.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Read the review</mj-button>`),
      deepLinkTpl: '{{reviewUrl}}',
    },
    push: {
      subject: 'New review for {{entityName}}',
      body: '{{reviewerName}} rated it {{rating}}.',
      deepLinkTpl: '{{reviewUrl}}',
    },
    inbox: {
      subject: 'New review for {{entityName}}',
      body: '{{reviewerName}} left a {{rating}} review of {{entityName}}.',
      deepLinkTpl: '{{reviewUrl}}',
    },
  },

  'reviews_content.reply': {
    push: {
      subject: '{{entityName}} replied to your review',
      body: 'Tap to read the reply.',
      deepLinkTpl: '{{reviewUrl}}',
    },
    inbox: {
      subject: '{{entityName}} replied to your review',
      body: 'The owner of {{entityName}} has replied to the review you left.',
      deepLinkTpl: '{{reviewUrl}}',
    },
  },

  'reviews_content.collection_invite': {
    email: {
      subject: '{{inviterName}} invited you to “{{collectionName}}”',
      body: emailLayout(`        <mj-text>{{inviterName}} would like you to help build their collection <strong>{{collectionName}}</strong>.</mj-text>
        <mj-text>Accepting lets you add places, products and events to it, and take yours back out again. You can leave at any time.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">See the collection</mj-button>`),
      deepLinkTpl: '{{collectionUrl}}',
    },
    push: {
      subject: 'Invitation to “{{collectionName}}”',
      body: '{{inviterName}} wants you to help build it.',
      deepLinkTpl: '{{collectionUrl}}',
    },
    inbox: {
      subject: '{{inviterName}} invited you to “{{collectionName}}”',
      body: 'Accepting lets you add and remove items in this collection.',
      deepLinkTpl: '{{collectionUrl}}',
    },
  },
};
