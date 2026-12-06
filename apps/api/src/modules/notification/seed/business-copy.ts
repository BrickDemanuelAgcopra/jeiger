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
import { emailFrame } from './email-frame.js';

function emailLayout(inner: string): string {
  return emailFrame(
    `${inner}`,
    `You are receiving this because this address was given on a {{siteName}} business listing. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

/*
 * TASK-267 (PRD §12 q1487): the decision on a submission. Handlebars has no
 * `eq` helper here, so the trigger passes one flag per outcome. The shell names
 * the account rather than the listing's public address: this goes to the
 * person who submitted, at their account's address.
 */
function decisionLayout(inner: string): string {
  return emailFrame(
    `${inner}`,
    `You are receiving this because you sent a request about a business on {{siteName}}. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

export const BUSINESS_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.approval': {
    email: {
      subject:
        '{{#if approved}}{{businessName}} is approved on {{siteName}}{{/if}}{{#if rejected}}Your request for {{businessName}} was not approved{{/if}}{{#if needsInfo}}{{siteName}} needs more information about {{businessName}}{{/if}}',
      body: decisionLayout(`        {{#if approved}}
        <mj-text>Good news: your request for <strong>{{businessName}}</strong> was approved.</mj-text>
        {{#if isAdd}}<mj-text>It's live on {{siteName}} now, so people can find it. Everything you set up while it waited is on show.</mj-text>{{/if}}
        {{/if}}
        {{#if rejected}}
        <mj-text>Your request for <strong>{{businessName}}</strong> was not approved.</mj-text>
        {{#if isAdd}}<mj-text>The listing stays hidden. Nobody else can see it.</mj-text>{{/if}}
        {{/if}}
        {{#if needsInfo}}
        <mj-text>Before deciding on <strong>{{businessName}}</strong>, {{siteName}} needs something more from you.</mj-text>
        {{/if}}
        {{#if note}}<mj-text>Note from the reviewer: {{note}}</mj-text>{{/if}}
        <mj-button href="{{dashboardUrl}}">Open your business dashboard</mj-button>`),
    },
    inbox: {
      subject:
        '{{#if approved}}{{businessName}} is approved{{/if}}{{#if rejected}}{{businessName}} was not approved{{/if}}{{#if needsInfo}}More information needed{{/if}}',
      body: '{{#if approved}}Your request for {{businessName}} was approved.{{#if isAdd}} It is live now.{{/if}}{{/if}}{{#if rejected}}Your request for {{businessName}} was not approved.{{/if}}{{#if needsInfo}}{{siteName}} needs more information about {{businessName}}.{{/if}}{{#if note}} Note: {{note}}{{/if}} Open your business dashboard to see it.',
    },
  },

  'business.submission_verify': {
    email: {
      subject: 'Confirm the business email for {{businessName}}',
      body: emailLayout(`        <mj-text>Someone gave this address while adding or claiming <strong>{{businessName}}</strong> on {{siteName}}.</mj-text>
        <mj-text>Confirming it is what lets a reviewer look at the request. The link works once and expires in {{expiresInHours}} hours.</mj-text>
        <mj-button href="{{verifyUrl}}">Confirm business email</mj-button>
        <mj-text font-size="13px" mj-class="muted">If this was not you, ignore this message. Nothing happens to any listing until somebody confirms the address and a reviewer approves the request.</mj-text>`),
    },
  },
};
