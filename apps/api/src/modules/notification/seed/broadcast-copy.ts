/**
 * Copy for an organizer broadcast (P88a · `NOT-1`; feature map §32
 * "Organizer broadcasts"; ADR-112).
 *
 * One template for both subjects: a group's members and an event's attendees
 * receive the same shape of message — who sent it, about what, and what they
 * wrote. `subjectName` is the group's or the event's name, which is all a
 * recipient needs to place it.
 *
 * **`email` is catalogued and will refuse until PRD §12 q247 closes.** The
 * fan-out addresses `{ userId }` recipients, and the engine sends email only to
 * an address the trigger supplies, so push and inbox go out and the email row
 * logs `no_address`. Written anyway, because §32's Super Admin column names an
 * "email provider" for this row and the day q247 is answered this needs no
 * deploy — `business-page-copy.ts` made the same call for the same reason.
 *
 * **No SMS.** An organizer's message to two hundred members is not what a text
 * message is for, and the catalogue lists no SMS channel for it.
 *
 * The deep link is `BROADCAST_DEEP_LINK_TEMPLATE`, a path with the id in it
 * (PRD §12 q541), which opens the broadcast's own page — the only place the
 * whole body is guaranteed to be shown, since a push carries the title alone.
 */

import { BROADCAST_DEEP_LINK_TEMPLATE } from '@jeiger/contracts';

import type { AccountCopy } from './account-copy.js';
import { emailLayout } from './restaurant-copy.js';

const ORGANIZER_FOOTER =
  'You are receiving this because you are part of {{subjectName}} on {{siteName}}.';

export const BROADCAST_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.organizer_broadcast': {
    email: {
      subject: '{{subjectName}}: {{title}}',
      body: emailLayout(
        `        <mj-text><strong>{{senderName}}</strong> sent a message to {{subjectName}}.</mj-text>
        <mj-text font-size="18px" font-weight="700">{{title}}</mj-text>
        <mj-text>{{body}}</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Open it</mj-button>`,
        ORGANIZER_FOOTER,
      ),
      deepLinkTpl: BROADCAST_DEEP_LINK_TEMPLATE,
    },
    push: {
      subject: '{{subjectName}}',
      body: '{{title}}',
      deepLinkTpl: BROADCAST_DEEP_LINK_TEMPLATE,
    },
    inbox: {
      subject: '{{subjectName}}: {{title}}',
      body: '{{senderName}}: {{body}}',
      deepLinkTpl: BROADCAST_DEEP_LINK_TEMPLATE,
    },
  },
};
