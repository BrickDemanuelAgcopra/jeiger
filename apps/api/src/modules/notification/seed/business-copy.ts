/**
 * The English copy for the one Business template P19 fires
 * (`business.submission_verify`, feature map §8's "email verify", `BIZ-2`).
 *
 * `account-copy.ts` states the rule this file follows: **copy ships with the
 * prompt that fires the trigger.** Every other non-Account key is seeded as an
 * empty, disabled row because the feature that would send it does not exist
 * yet; this one is fired by `SubmissionService` today, and a catalogued-but-
 * empty template there would mean an add-a-business submission whose
 * verification link can never be sent — a broken flow rather than a pending one.
 *
 * **The MJML shell is deliberately not shared with `account-copy.ts`.** That
 * one belongs to the Account family and P09; importing it here would make a
 * change to the account frame a change to the business frame, which is exactly
 * the coupling a template system exists to avoid. The two are similar today
 * because the brand is one brand — and when it stops being, the copy an
 * administrator edits is what changes, not this file.
 *
 * There is no `inbox` variant, and that is the point of the trigger: an in-app
 * copy proves nothing about the address, which is the one thing this message
 * exists to establish.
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
          You are receiving this because this address was given on a {{siteName}} business listing.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const BUSINESS_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.submission_verify': {
    email: {
      subject: 'Confirm this address for {{businessName}}',
      body: emailLayout(`        <mj-text>Someone gave this address while adding or claiming <strong>{{businessName}}</strong> on {{siteName}}.</mj-text>
        <mj-text>Confirming it is what lets a reviewer look at the request. The link works once and expires in {{expiresInHours}} hours.</mj-text>
        <mj-button href="{{verifyUrl}}" background-color="#ff5a1f" border-radius="8px">Confirm this address</mj-button>
        <mj-text font-size="13px" color="#7b8794">If this was not you, ignore this message. Nothing happens to any listing until somebody confirms the address and a reviewer approves the request.</mj-text>`),
    },
  },
};
