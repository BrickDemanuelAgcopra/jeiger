/**
 * Copy for the three dating templates P67 fires (`DATE-4`; feature map §32
 * "Dating: new match, message, expiring match").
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
  'dating.match_expiring': {
    push: { subject: 'A match is expiring', body: EXPIRING_BODY, deepLinkTpl: CHAT },
    inbox: { subject: 'A match is expiring', body: EXPIRING_BODY, deepLinkTpl: CHAT },
  },
};
