/**
 * Telnyx SMS and the voice OTP (TASK-111, ADR-175 §2 and §4) — the vendor
 * behind `SmsProvider` and `VoiceProvider`, in place of Twilio's.
 *
 * One class for both because they are one account and one API key; the two
 * capabilities stay separate ports, so a caller that only texts depends only on
 * `SmsProvider`.
 *
 * **SMS goes through the Messaging Profile's number pool**:
 * `POST /v2/messages` with `messaging_profile_id` and no `from`, which is how
 * Telnyx's number-pool send is documented
 * (developers.telnyx.com/docs/messaging/messages/number-pool). The profile owns
 * the sender pool and, with Advanced Opt-Out on, STOP/HELP — the compliance
 * obligation Twilio's Messaging Service carried. A template that names its own
 * sender (an alphanumeric id) sends it as `from` beside the profile, which
 * Telnyx requires for one.
 *
 * **The voice OTP is one TeXML call** through the account-scoped endpoint
 * (`POST /v2/texml/Accounts/{account_sid}/Calls` with `ApplicationSid`, `From`,
 * `To`, inline `Texml` and `Timeout`), so no webhook has to be reachable for it.
 * Account-scoped since TASK-111c: the connection-scoped call documents no ring
 * timeout, and its 30 s default cancelled the failover to a second carrier on
 * the route to the Philippines (Telnyx support, 2026-10-29). The spoken text is
 * escaped into TeXML ({@link otpTexml}): it is an administrator-editable
 * template, untrusted markup as far as XML is concerned.
 *
 * Every key is optional (ADR-175 §1). Without the API key and the profile,
 * `isConfigured()` is false and the registry reports SMS unavailable; without
 * the application, the caller id or the account, `canCall()` is false and the client offers
 * "resend the text" instead.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';

import { TelnyxApi, dataOf, type TelnyxFetch } from '../../../common/telnyx/telnyx-api.js';
import { texmlDocument, texmlElement, texmlText } from '../../../common/telnyx/texml.js';
import { EnvService } from '../../../env/env.service.js';
import type {
  OutboundSms,
  OutboundVoice,
  ProviderSendResult,
  SmsProvider,
  VoiceProvider,
} from './provider.types.js';

/**
 * The TeXML for a spoken one-time code.
 *
 * Said twice with a pause between, because a code heard once over a phone line
 * is a code written down wrong. The caller spaces the digits so text-to-speech
 * reads them one at a time (`VoiceOtpService.spellOut`).
 */
export function otpTexml(message: string): string {
  const say = texmlElement('Say', {}, texmlText(message));
  return texmlDocument([
    texmlElement('Pause', { length: 1 }),
    say,
    texmlElement('Pause', { length: 1 }),
    say,
  ]);
}

/** The id Telnyx gave a message or a call, read defensively. */
function idOf(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const id = (value as Record<string, unknown>)[key];
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

@Injectable()
export class TelnyxAdapter implements SmsProvider, VoiceProvider {
  readonly name = 'telnyx';
  private readonly logger = new Logger(TelnyxAdapter.name);
  private client: TelnyxApi | undefined;

  /**
   * @param fetchFn injected by the tests. `@Optional()`, so Nest passes
   * `undefined` and the global `fetch` applies.
   */
  constructor(
    private readonly env: EnvService,
    @Optional() private readonly fetchFn?: TelnyxFetch,
  ) {}

  /** The API key and the Messaging Profile are deployed. */
  isConfigured(): boolean {
    return (
      this.env.optional('TELNYX_API_KEY') !== undefined &&
      this.env.optional('TELNYX_MESSAGING_PROFILE_ID') !== undefined
    );
  }

  /**
   * The voice OTP also needs the TeXML application it is placed through, a
   * caller id and the account whose Calls endpoint takes the ring timeout.
   */
  canCall(): boolean {
    return (
      this.env.optional('TELNYX_API_KEY') !== undefined &&
      this.env.optional('TELNYX_VOICE_CONNECTION_ID') !== undefined &&
      this.env.optional('TELNYX_VOICE_FROM_NUMBER') !== undefined &&
      this.env.optional('TELNYX_ACCOUNT_SID') !== undefined
    );
  }

  async send(message: OutboundSms): Promise<ProviderSendResult> {
    const profile = this.env.optional('TELNYX_MESSAGING_PROFILE_ID');
    if (profile === undefined) {
      throw new Error('TELNYX_MESSAGING_PROFILE_ID is not set, so SMS is unavailable.');
    }
    const answer = await this.telnyx().request('POST', '/messages', {
      json: {
        to: message.to,
        text: message.body,
        messaging_profile_id: profile,
        ...(message.from === undefined ? {} : { from: message.from }),
      },
    });
    return { messageId: idOf(dataOf(answer), 'id') };
  }

  async call(message: OutboundVoice): Promise<ProviderSendResult> {
    const application = this.env.optional('TELNYX_VOICE_CONNECTION_ID');
    const from = this.env.optional('TELNYX_VOICE_FROM_NUMBER');
    const account = this.env.optional('TELNYX_ACCOUNT_SID');
    if (application === undefined || from === undefined || account === undefined) {
      throw new Error(
        'TELNYX_VOICE_CONNECTION_ID, TELNYX_VOICE_FROM_NUMBER or TELNYX_ACCOUNT_SID is not set, so the voice OTP fallback is unavailable.',
      );
    }
    const answer = await this.telnyx().request(
      'POST',
      `/texml/Accounts/${encodeURIComponent(account)}/Calls`,
      {
        json: {
          ApplicationSid: application,
          From: from,
          To: message.to,
          Texml: otpTexml(message.message),
          Timeout: message.ringSeconds,
        },
      },
    );
    // Documented as `{ from, to, status }` — no call id, so the log row has none
    // and the call is found in the CDRs by time and number (TASK-111c). Read
    // defensively in case Telnyx does send one.
    return { messageId: idOf(answer, 'call_sid') };
  }

  private telnyx(): TelnyxApi {
    if (this.client === undefined) {
      const key = this.env.optional('TELNYX_API_KEY');
      if (key === undefined) throw new Error('TELNYX_API_KEY is not set.');
      this.client = new TelnyxApi(key, this.fetchFn);
      this.logger.log('Telnyx client configured');
    }
    return this.client;
  }
}
