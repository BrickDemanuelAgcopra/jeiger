/**
 * The English copy for P79's two advertising triggers (`ADS-1`, `ADS-2`;
 * feature map §26 "moderation", "billing"):
 *
 * - `business.ad_reviewed` — a campaign or paid promotion was approved, or
 *   rejected with a reason the advertiser can act on;
 * - `business.ad_payment_failed` — a day of auction spend could not be charged
 *   and the business's campaigns stopped until it is paid.
 *
 * The rule `account-copy.ts` states: **copy ships with the prompt that fires the
 * trigger.** `amount` arrives formatted by the API; `approved` is a boolean the
 * template branches on so one key carries both outcomes, and `note` is the
 * reviewer's sentence, empty on an approval without one.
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
          You are receiving this because you advertise {{businessName}} on {{siteName}}.
          {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}
        </mj-text>
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

export const ADS_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'business.ad_reviewed': {
    email: {
      subject:
        '{{#if approved}}{{campaignName}} is live{{else}}{{campaignName}} needs changes{{/if}}',
      body: emailLayout(
        `        {{#if approved}}<mj-text><strong>{{campaignName}}</strong> for {{businessName}} was approved and is now running.</mj-text>{{else}}<mj-text><strong>{{campaignName}}</strong> for {{businessName}} was not approved.</mj-text>
        <mj-text>{{note}}</mj-text>{{/if}}
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Open the campaign</mj-button>`,
      ),
      deepLinkTpl: '{{campaignUrl}}',
    },
    push: {
      subject: '{{#if approved}}Your ad is live{{else}}Your ad needs changes{{/if}}',
      body: '{{campaignName}}',
      deepLinkTpl: '{{campaignUrl}}',
    },
    inbox: {
      subject:
        '{{#if approved}}{{campaignName}} is live{{else}}{{campaignName}} needs changes{{/if}}',
      body: '{{#if approved}}Approved and running.{{else}}Not approved: {{note}}{{/if}}',
      deepLinkTpl: '{{campaignUrl}}',
    },
  },
  'business.ad_payment_failed': {
    email: {
      subject: 'We could not charge {{amount}} for {{businessName}}’s ads',
      body: emailLayout(
        `        <mj-text>We could not take <strong>{{amount}}</strong> for {{businessName}}’s advertising from the saved card.</mj-text>
        <mj-text>Your campaigns are paused until it is paid.</mj-text>
        <mj-button href="{{deepLink}}" background-color="#ff5a1f" border-radius="8px">Pay now</mj-button>`,
      ),
      deepLinkTpl: '{{billingUrl}}',
    },
    push: {
      subject: 'Your ads are paused',
      body: 'We could not charge {{amount}}. Pay it to resume your campaigns.',
      deepLinkTpl: '{{billingUrl}}',
    },
    inbox: {
      subject: 'Your ads are paused',
      body: 'We could not charge {{amount}} for {{businessName}}’s advertising. Pay it to resume your campaigns.',
      deepLinkTpl: '{{billingUrl}}',
    },
  },
};
