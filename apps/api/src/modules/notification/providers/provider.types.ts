/**
 * Step 10 of PDD §12: the provider adapters, behind interfaces.
 *
 * Every adapter answers the same three questions — what am I called, am I
 * configured, and can you send this — and nothing else. Three consequences, all
 * of them the reason this file exists:
 *
 *  - **A unit test needs no credentials.** `EmailProviderRegistry`'s failover is
 *    tested against two four-line fakes, which is the only way to test "the
 *    primary threw and the secondary delivered" at all: nobody can make SendGrid
 *    fail on demand.
 *  - **`isConfigured()` is a first-class answer, not a thrown error.** A
 *    deployment has credentials for some providers and not others — locally,
 *    only Mailpit — and "not configured" is a normal state the registry skips
 *    over, whereas "configured and broken" is a failure it fails over from and
 *    logs. Collapsing the two would make a missing API key look like an outage.
 *  - **The adapter never decides policy.** It does not consult the suppression
 *    list, it does not throttle and it does not retry. Those are the pipeline's,
 *    which is what keeps them uniform across four channels and three vendors.
 *
 * An adapter **throws** on failure rather than returning an outcome. The
 * pipeline's contract with BullMQ is that a throw is a retry, and a vendor
 * failure is exactly a retry; an adapter returning `{outcome:'failed'}` would
 * have to be translated back into a throw by every caller.
 */

import type { PushTarget } from '../notification.types.js';

/** A message on its way to an email provider. */
export interface OutboundEmail {
  readonly to: string;
  readonly subject: string;
  /** HTML when the template compiled through MJML. */
  readonly html?: string | undefined;
  /** Always present: every email carries a plain-text alternative. */
  readonly text: string;
  /** The template's `sender`, or the deployment default when it had none. */
  readonly fromAddress: string;
  readonly fromName: string;
  /**
   * `List-Unsubscribe` / `List-Unsubscribe-Post` (RFC 8058), when the message
   * carries an unsubscribe link. Passed as headers rather than built by each
   * adapter so all three send the identical pair.
   */
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

/** A message on its way to an SMS provider. */
export interface OutboundSms {
  /** E.164. */
  readonly to: string;
  readonly body: string;
  /** A sender id or short code; `undefined` uses the Messaging Profile's number pool. */
  readonly from?: string | undefined;
}

/** A voice call carrying a spoken one-time code (`AUTH-1`, the OTP fallback). */
export interface OutboundVoice {
  readonly to: string;
  /** Already-rendered text; the adapter turns it into speech. */
  readonly message: string;
  /** How long the call rings before the vendor gives up (`notification.voice_otp_ring_seconds`). */
  readonly ringSeconds: number;
}

/**
 * A push notification.
 *
 * `tokens` carries the **platform with each token** rather than a bare string
 * array, which is what P34 changed and why: push is the one channel where the
 * vendor is chosen by the device, not by the deployment, so `PushAdapter` has
 * to split the list between FCM and APNs. A `readonly string[]` — which is what
 * P09 declared, with nothing populating it — could not express that, and the
 * adapter would have had to guess a transport or query the table itself.
 */
export interface OutboundPush {
  readonly tokens: readonly PushTarget[];
  readonly title: string;
  readonly body: string;
  /** The deep link, delivered as data so the app can route without parsing. */
  readonly data?: Readonly<Record<string, string>> | undefined;
}

/** What every adapter answers with. */
export interface ProviderSendResult {
  /** The vendor's own id for the message, when it gives one. */
  readonly messageId?: string | undefined;
}

interface ProviderBase {
  /** `smtp`, `sendgrid`, `brevo`, `telnyx`, `console`, `push`, `inbox`. */
  readonly name: string;
  /** Whether this deployment has what the adapter needs to send. */
  isConfigured(): boolean;
}

export interface EmailProvider extends ProviderBase {
  send(message: OutboundEmail): Promise<ProviderSendResult>;
}

export interface SmsProvider extends ProviderBase {
  send(message: OutboundSms): Promise<ProviderSendResult>;
}

export interface VoiceProvider extends ProviderBase {
  call(message: OutboundVoice): Promise<ProviderSendResult>;
}

export interface PushProvider extends ProviderBase {
  send(message: OutboundPush): Promise<ProviderSendResult>;
}

/**
 * Thrown when no adapter for a channel is configured.
 *
 * Distinct from a vendor failure: retrying it is pointless, so the processor
 * turns it into an `UnrecoverableError` and the job dead-letters immediately
 * with a message an operator can act on.
 */
export class NoProviderConfiguredError extends Error {
  constructor(readonly channel: string) {
    super(`No ${channel} provider is configured for this deployment.`);
    this.name = 'NoProviderConfiguredError';
  }
}

/** Thrown when every configured adapter for a channel failed. */
export class AllProvidersFailedError extends Error {
  constructor(
    readonly channel: string,
    readonly failures: readonly { readonly provider: string; readonly error: string }[],
  ) {
    super(
      `Every ${channel} provider failed: ` +
        failures.map((failure) => `${failure.provider} (${failure.error})`).join('; '),
    );
    this.name = 'AllProvidersFailedError';
  }
}
