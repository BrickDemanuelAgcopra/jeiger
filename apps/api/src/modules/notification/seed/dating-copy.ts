/**
 * Copy for the dating templates P67 fires (`DATE-4`; feature map §32
 * "Dating: new match, message, expiring match"), P68's SuperSwipe notice and
 * P69's two Share Date messages (`DATE-6`), and P70's four verification
 * notices (`VER-1`).
 *
 * Push and inbox only — the catalogue gives these keys no email channel.
 * Every sentence is written per recipient: `youMoveFirst` is whether *this*
 * person must write first, and `hoursLeft` is the window in hours, never a
 * clock time (the engine does not know the recipient's zone, P60). Ids only:
 * the other person's name is rendered by the client from the match it
 * reads, and a message's text never enters a notification (the
 * `business.message` argument).
 */

import {
  LIKED_YOU_DEEP_LINK,
  MATCH_CHAT_DEEP_LINK_TEMPLATE,
  VERIFICATION_DEEP_LINK,
} from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';
import { emailFrame } from './email-frame.js';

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
  return emailFrame(
    `${inner}`,
    `You are receiving this because {{sharerName}} named you as a trusted contact on {{siteName}}. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

const SHARE_EMAIL = `        <mj-text><strong>{{sharerName}}</strong> is going on a date and shared where and when with you.</mj-text>
        <mj-text>The page shows the time, the place and who they are meeting, and stays up to date if anything changes. It stops working {{expiresAt}}.</mj-text>
        <mj-button href="{{{shareUrl}}}">See the date</mj-button>`;

const SHARE_UPDATED_EMAIL = `        <mj-text>{{changeText}}</mj-text>
        <mj-text>Open the link {{sharerName}} shared with you earlier to see the latest.</mj-text>`;

const NEW_MATCH_BODY =
  "It's a match! {{#if youMoveFirst}}You make the first move — you have {{hoursLeft}} hours before it expires.{{else}}You have {{hoursLeft}} hours to start the conversation.{{/if}}";

const EXPIRING_BODY =
  '{{#if youMoveFirst}}Your match expires in {{hoursLeft}} hours. Make the first move, or extend it.{{else}}A match expires in {{hoursLeft}} hours. Extend it if you would like more time.{{/if}}';

/*
 * P70 · `VER-1`. Every verification notice deep-links to the person's own
 * verification screen. `kindLabel` is "photo" or "ID"; `reasonText` is the
 * closed rejection code's sentence (`VERIFICATION_REJECTION_MESSAGES`) and
 * `retryText` says whether and when another attempt is possible — in days,
 * never a clock time. The match request names the asker by display name only.
 */
const VERIFIED_BODY =
  'Your {{kindLabel}} verification was approved — the badge is on your profile.';
const REJECTED_BODY =
  'Your {{kindLabel}} verification was not approved. {{reasonText}} {{retryText}}';
const REVERIFY_BODY =
  'Please verify your {{kindLabel}} again. Your badge is off until the new check is done.';
const REQUEST_BODY = '{{requesterName}} asked you to verify your photos.';

function onBoth(subject: string, body: string): Readonly<Record<string, AccountCopy>> {
  return {
    push: { subject, body, deepLinkTpl: VERIFICATION_DEEP_LINK },
    inbox: { subject, body, deepLinkTpl: VERIFICATION_DEEP_LINK },
  };
}

export const DATING_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'dating.verification_approved': onBoth('You are verified', VERIFIED_BODY),
  'dating.verification_rejected': onBoth('Verification not approved', REJECTED_BODY),
  'dating.reverify_required': onBoth('Please verify again', REVERIFY_BODY),
  'dating.verification_request': onBoth('Verification requested', REQUEST_BODY),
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
