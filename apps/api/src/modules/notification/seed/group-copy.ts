/**
 * The English copy for the two Events templates P42 fires (`GRP-2`, feature map
 * §10, §32).
 *
 * `account-copy.ts` states the rule this file follows: **copy ships with the
 * prompt that fires the trigger.** Every other key in the Events family is
 * seeded as an empty, disabled row because the feature that would send it does
 * not exist yet; these two are fired by `GroupMembershipService` today, and a
 * catalogued-but-empty template here would mean an organizer who never learns
 * somebody is waiting and a member who never learns they were let in — a broken
 * flow rather than a pending one.
 *
 * **The MJML shell is deliberately not shared** with `account-copy.ts`,
 * `business-copy.ts` or `content-copy.ts`, for the reason the latter two
 * record: importing one would make a change to the account frame a change to
 * this one, which is exactly the coupling a template system exists to avoid.
 * The four are similar today because the brand is one brand — and when it stops
 * being, what changes is the copy an administrator edits, not this file.
 *
 * **Neither is transactional**, and the footer says so. Only the Account family
 * ignores a category preference (ADR-016), and being told that somebody wants
 * to join a group you run is exactly the kind of message a person is entitled
 * to mute.
 *
 * **`deepLinkTpl` carries the *path* and the body links to `{{deepLink}}`.**
 * The trigger supplies `groupUrl` as a site-relative path; `DispatchProcessor`
 * renders the template, checks it against `DeepLinkTemplateSchema` and turns it
 * into both an absolute web URL (`{{deepLink}}`) and a `jeiger://` one. An
 * `href` pointing straight at the relative variable would be a dead link in a
 * mail client — the arrangement `account.registration` already uses.
 *
 * **`requesterName` is a display name or the word "Someone".**
 * `GroupMembershipService` resolves it through `PROFILE_NAMES` and falls back
 * rather than passing an id: an organizer reading "3f2a…-… asked to join"
 * learns nothing, and an account with no display name is an ordinary state.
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
          You are receiving this because of a group you belong to or manage on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const GROUP_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'events.join_request': {
    email: {
      subject: '{{requesterName}} would like to join {{groupName}}',
      body: emailLayout(`        <mj-text><strong>{{requesterName}}</strong> has asked to join <strong>{{groupName}}</strong>.</mj-text>
        <mj-text>Their answers to your membership questions are on the members page, where you can approve or decline the request.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Review the request</mj-button>`),
      deepLinkTpl: '{{groupUrl}}',
    },
    push: {
      subject: 'New join request for {{groupName}}',
      body: '{{requesterName}} would like to join.',
      deepLinkTpl: '{{groupUrl}}',
    },
    inbox: {
      subject: '{{requesterName}} would like to join {{groupName}}',
      body: 'Review their answers and approve or decline the request from the members page.',
      deepLinkTpl: '{{groupUrl}}',
    },
  },

  'events.join_approved': {
    email: {
      subject: 'You are in — welcome to {{groupName}}',
      body: emailLayout(`        <mj-text>Your request to join <strong>{{groupName}}</strong> has been approved.</mj-text>
        <mj-text>You can see what the group is planning, and you can leave at any time.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Open the group</mj-button>`),
      deepLinkTpl: '{{groupUrl}}',
    },
    push: {
      subject: 'Welcome to {{groupName}}',
      body: 'Your request to join was approved.',
      deepLinkTpl: '{{groupUrl}}',
    },
    inbox: {
      subject: 'You are now a member of {{groupName}}',
      body: 'Your request to join was approved. You can leave at any time.',
      deepLinkTpl: '{{groupUrl}}',
    },
  },
};
