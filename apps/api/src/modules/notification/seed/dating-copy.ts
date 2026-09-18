/**
 * Copy for the dating templates P67 fires (`DATE-4`; feature map §32
 * "Dating: new match, message, expiring match"), P68's SuperSwipe notice and
 * P69's two Share Date messages (`DATE-6`).
 *
 * Push and inbox only — the catalogue gives these keys no email channel.
 * Every sentence is written per recipient: `youMoveFirst` is whether *this*
 * person must write first, and `hoursLeft` is the window in hours, never a
 * clock time (the engine does not know the recipient's zone, P60). Ids only:
 * the other person's name is rendered by the client from the match it
 * reads, and a message's text never enters a notification (the
 * `business.message` argument).
 */

import { LIKED_YOU_DEEP_LINK, MATCH_CHAT_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';

const CHAT = MATCH_CHAT_DEEP_LINK_TEMPLATE;

/**
 * P69 · Share Date. To a trusted contact — an address or a number, never an
 * account — so email and SMS only, and the footer says why they received it.
 * `{{{shareUrl}}}` is raw for the reason `invitation-copy.ts` records (built
 * by the API from the configured origin and a minted token, nothing typed).
 * `expiresAt` is an ISO instant, rendered as given (the engine does not know
 * the recipient's zone). The change notice carries no link: they have it.
 */
function shareEmailLayout(inner: string): string {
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
          You are receiving this because {{sharerName}} named you as a trusted contact on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const SHARE_EMAIL = `        <mj-text><strong>{{sharerName}}</strong> is going on a date and shared where and when with you.</mj-text>
        <mj-text>The page shows the time, the place and who they are meeting, and stays up to date if anything changes. It stops working {{expiresAt}}.</mj-text>
        <mj-button href="{{{shareUrl}}}" background-color="#ff5a1f" border-radius="8px">See the date</mj-button>`;

const SHARE_UPDATED_EMAIL = `        <mj-text>{{changeText}}</mj-text>
        <mj-text>Open the link {{sharerName}} shared with you earlier to see the latest.</mj-text>`;

const NEW_MATCH_BODY =
  "It's a match! {{#if youMoveFirst}}You make the first move — you have {{hoursLeft}} hours before it expires.{{else}}You have {{hoursLeft}} hours to start the conversation.{{/if}}";

const EXPIRING_BODY =
  '{{#if youMoveFirst}}Your match expires in {{hoursLeft}} hours. Make the first move, or extend it.{{else}}A match expires in {{hoursLeft}} hours. Extend it if you would like more time.{{/if}}';

export const DATING_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'dating.new_match': {
    push: { subject: 'New match', body: NEW_MATCH_BODY, deepLinkTpl: CHAT },
    inbox: { subject: 'New match', body: NEW_MATCH_BODY, deepLinkTpl: CHAT },
  },
  'dating.message': {
    push: { subject: 'New message', body: 'A match sent you a message.', deepLinkTpl: CHAT },
    inbox: { subject: 'New message', body: 'A match sent you a message.', deepLinkTpl: CHAT },
  },
  /*
   * P68. To the target, after the SuperSwipe commits. It says that somebody
   * did and deep-links to Liked You, which decides — blurred or full — what the
   * recipient may see of who (PRD §12 q396).
   */
  'dating.superswipe_received': {
    push: {
      subject: 'Someone SuperSwiped you',
      body: 'Someone really likes you — see who in Liked You.',
      deepLinkTpl: LIKED_YOU_DEEP_LINK,
    },
    inbox: {
      subject: 'Someone SuperSwiped you',
      body: 'Someone really likes you — see who in Liked You.',
      deepLinkTpl: LIKED_YOU_DEEP_LINK,
    },
  },
  'dating.share_date': {
    email: {
      subject: '{{sharerName}} shared a date with you',
      body: shareEmailLayout(SHARE_EMAIL),
    },
    sms: {
      body: '{{siteName}}: {{sharerName}} shared where and when their date is. Details, kept up to date: {{{shareUrl}}}',
    },
  },
  'dating.share_date_updated': {
    email: {
      subject: 'The date {{sharerName}} shared has changed',
      body: shareEmailLayout(SHARE_UPDATED_EMAIL),
    },
    sms: {
      body: '{{siteName}}: {{changeText}} Open the link {{sharerName}} shared with you for the latest.',
    },
  },
  'dating.match_expiring': {
    push: { subject: 'A match is expiring', body: EXPIRING_BODY, deepLinkTpl: CHAT },
    inbox: { subject: 'A match is expiring', body: EXPIRING_BODY, deepLinkTpl: CHAT },
  },
};
