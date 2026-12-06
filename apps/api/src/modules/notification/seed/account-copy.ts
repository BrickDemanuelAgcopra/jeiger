/**
 * The English copy for the Account templates (`NOT-1`, P09; `AUTH-3`, P10).
 *
 * These are the only templates with copy. Every other catalogued key is seeded
 * as an empty, disabled row — see `notification-templates.ts` in
 * `@jeiger/contracts` for why.
 *
 * **Email bodies are MJML.** The renderer detects an `<mjml>` root and compiles
 * it, so a template that is plain HTML or plain text still works; MJML is here
 * because a hand-written table layout that survives Outlook is exactly the thing
 * nobody should be maintaining by hand. Handlebars runs *first*, so `{{#if}}`
 * around an `<mj-section>` is legal and values are HTML-escaped before MJML ever
 * sees them.
 *
 * **SMS bodies are plain text and short.** A GSM-7 segment is 160 characters and
 * a concatenated message is billed per segment, so the OTP copy is written to
 * fit one.
 *
 * `{{deepLink}}` and `{{unsubscribeUrl}}` are supplied by the engine, not by the
 * trigger — see `render-context.ts` — so a template can link to itself without
 * every caller having to build a URL.
 */

import { emailFrame } from './email-frame.js';

/** The shared MJML shell. One place for the brand frame, so copy stays copy. */
function emailLayout(inner: string): string {
  return emailFrame(
    `${inner}`,
    `You are receiving this because you have a {{siteName}} account. {{#if unsubscribeUrl}}<a href="{{unsubscribeUrl}}">Unsubscribe</a>{{/if}}`,
  );
}

/** One template's copy, per channel. Only the channels the catalogue lists. */
export interface AccountCopy {
  readonly subject?: string;
  readonly body: string;
  readonly deepLinkTpl?: string;
}

export const ACCOUNT_COPY: Readonly<Record<string, Readonly<Record<string, AccountCopy>>>> = {
  'account.registration': {
    email: {
      subject: 'Welcome to {{siteName}}, {{displayName}}',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>Your {{siteName}} account is ready. Add a few interests and we will start showing you products, places and events near you.</mj-text>
        <mj-button href="{{deepLink}}">Finish your profile</mj-button>`),
      deepLinkTpl: '/profile/edit',
    },
    inbox: {
      subject: 'Welcome to {{siteName}}',
      body: 'Your account is ready, {{displayName}}. Add a few interests to personalise your feed.',
      deepLinkTpl: '/profile/edit',
    },
  },

  'account.verification': {
    email: {
      subject: 'Confirm your email to finish setting up {{siteName}}',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>Confirm your email to finish setting up your {{siteName}} account. The link expires in {{expiresInHours}} hours.</mj-text>
        <mj-button href="{{verifyUrl}}">Confirm my email</mj-button>
        <mj-text font-size="13px" mj-class="muted">If you did not create an account, you can ignore this message.</mj-text>`),
    },
  },

  /*
   * Sent to the **new** address, which the account does not own yet — so the
   * copy names neither the old address nor the account beyond its display
   * name. Somebody who received this by a typo learns only that a stranger
   * mistyped an address, which is the least this mail can disclose and still
   * be actionable.
   *
   * The matching warning to the *old* address is `account.security_alert`.
   */
  'account.email_change': {
    email: {
      subject: 'Confirm your new {{siteName}} email address',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>Confirm your new email address to start signing in with it. The link works once and expires in {{expiresInHours}} hours.</mj-text>
        <mj-button href="{{confirmUrl}}">Confirm new address</mj-button>
        <mj-text font-size="13px" mj-class="muted">Until you confirm, nothing has changed. If you were not expecting this, ignore the message — someone probably mistyped their own address.</mj-text>`),
    },
  },

  'account.password_reset': {
    email: {
      subject: 'Reset your {{siteName}} password',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>Use the button below to choose a new password. The link works once and expires in {{expiresInMinutes}} minutes.</mj-text>
        <mj-button href="{{resetUrl}}">Choose a new password</mj-button>
        <mj-text font-size="13px" mj-class="muted">If you did not ask for this, you can ignore this message — your password has not changed. Setting a new one signs you out on every device.</mj-text>`),
    },
  },

  'account.otp': {
    // One GSM-7 segment: the code, what it is for, and a warning. No link — an
    // SMS with a link in it is what every phishing kit sends.
    sms: {
      body: '{{code}} is your {{siteName}} code. It expires in {{expiresInMinutes}} minutes. We will never ask you for it.',
    },
    email: {
      subject: 'Your {{siteName}} code is {{code}}',
      body: emailLayout(`        <mj-text>Your verification code:</mj-text>
        <mj-text mj-class="code">{{code}}</mj-text>
        <mj-spacer height="16px" />
        <mj-text>It expires in {{expiresInMinutes}} minutes. {{siteName}} will never ask you for this code.</mj-text>`),
    },
  },

  'account.security_alert': {
    email: {
      subject: 'Security alert on your {{siteName}} account',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>{{eventDescription}}</mj-text>
        <mj-text font-size="13px" mj-class="muted">When: {{occurredAt}}{{#if ipCity}} · Near: {{ipCity}}{{/if}}</mj-text>
        <mj-text>If this was not you, change your password and sign out of every device now.</mj-text>
        <mj-button href="{{deepLink}}">Review security settings</mj-button>`),
      deepLinkTpl: '/settings/security',
    },
    inbox: {
      subject: 'Security alert',
      body: '{{eventDescription}} ({{occurredAt}}). If this was not you, review your security settings.',
      deepLinkTpl: '/settings/security',
    },
  },

  'account.deletion': {
    email: {
      subject: 'Your {{siteName}} account is scheduled for deletion',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>We have received your request to delete your account. Your data will be erased permanently after {{restoreUntil}}.</mj-text>
        <mj-text>Changed your mind? You can restore the account any time before then.</mj-text>
        <mj-button href="{{restoreUrl}}">Restore my account</mj-button>`),
    },
  },

  // `AUTH-6`. The link is the credential, so the copy says how long it lives
  // and does not repeat it anywhere the reader might forward.
  'account.data_export_ready': {
    email: {
      subject: 'Your {{siteName}} data is ready to download',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>The copy of your {{siteName}} data you asked for is ready. The link below works until {{expiresAt}} and then stops — ask again any time if you need another copy.</mj-text>
        <mj-button href="{{downloadUrl}}">Download my data</mj-button>
        <mj-text font-size="13px" mj-class="muted">Anyone with this link can download the file, so keep it to yourself.</mj-text>`),
    },
  },

  // Feature map §1, "Account recovery via support". Deliberately says nothing
  // about whether the identifier matched an account: this reaches whoever typed
  // it, who may not be the account's owner and may not have an account at all.
  'account.recovery_request': {
    email: {
      subject: 'We have your {{siteName}} account recovery request',
      body: emailLayout(`        <mj-text>Hi there,</mj-text>
        <mj-text>We have received a request to help recover a {{siteName}} account using this email address. Someone from support will be in touch.</mj-text>
        <mj-text>Your reference is <strong>{{referenceId}}</strong>. Quote it in any reply.</mj-text>
        <mj-text font-size="13px" mj-class="muted">If this was not you, no action is needed and nothing about any account has changed.</mj-text>`),
    },
  },

  'account.billing_failure': {
    email: {
      subject: 'We could not take payment for {{planName}}',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>The payment of {{amount}} for your {{planName}} plan was declined. We will try again on {{retryOn}}.</mj-text>
        <mj-text>Updating your card now keeps the plan active.</mj-text>
        <mj-button href="{{billingUrl}}">Update payment method</mj-button>`),
    },
    inbox: {
      subject: 'Payment failed',
      body: 'The payment of {{amount}} for {{planName}} was declined. We will retry on {{retryOn}}.',
      deepLinkTpl: '/settings/billing',
    },
  },

  'account.renewal': {
    email: {
      subject: 'Your {{planName}} plan renews on {{renewsOn}}',
      body: emailLayout(`        <mj-text>Hi {{displayName}},</mj-text>
        <mj-text>Your {{planName}} plan renews on {{renewsOn}} for {{amount}}. No action is needed if you want to keep it.</mj-text>
        <mj-button href="{{billingUrl}}">Manage subscription</mj-button>`),
    },
    inbox: {
      subject: 'Subscription renewing',
      body: 'Your {{planName}} plan renews on {{renewsOn}} for {{amount}}.',
      deepLinkTpl: '/settings/billing',
    },
  },
};
