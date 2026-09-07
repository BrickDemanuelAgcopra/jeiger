/**
 * Twilio SMS and voice — the P09 prompt's "Twilio (SMS + voice OTP)".
 *
 * One class for both because they are one account, one credential pair and one
 * client: splitting them would mean two clients holding two HTTP agents against
 * the same host, and `isConfigured()` would have to answer the same question
 * twice. The two capabilities are still separate *ports* (`SmsProvider`,
 * `VoiceProvider`), so a caller that only sends SMS depends only on that.
 *
 * SMS goes through the Messaging Service (`TWILIO_MESSAGING_SERVICE_SID`) rather
 * than a bare `from` number: the service owns the sender pool, the sticky-sender
 * behaviour and the opt-out keyword handling (STOP/START), which is a compliance
 * obligation that would otherwise have to be re-implemented here.
 *
 * Voice is the OTP fallback, and it needs a real caller id — a Messaging Service
 * has no number to place a call from — hence `TWILIO_VOICE_FROM_NUMBER`. It is
 * optional, so `canCall()` is false on a deployment that did not buy one and
 * P11 falls back to "resend the SMS" rather than failing.
 *
 * **The spoken text is escaped into TwiML.** The message reaches this adapter
 * already rendered from an administrator-editable template, so it is untrusted
 * markup as far as XML is concerned; five character replacements are what stop a
 * template from injecting `<Dial>` into a call flow.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import twilio from 'twilio';

import { EnvService } from '../../../env/env.service.js';
import type {
  OutboundSms,
  OutboundVoice,
  ProviderSendResult,
  SmsProvider,
  VoiceProvider,
} from './provider.types.js';

/** The slice of the Twilio SDK this adapter uses; the tests supply a fake. */
export interface TwilioLikeClient {
  readonly messages: {
    create(options: {
      to: string;
      body: string;
      messagingServiceSid?: string;
      from?: string;
    }): Promise<{ sid: string }>;
  };
  readonly calls: {
    create(options: { to: string; from: string; twiml: string }): Promise<{ sid: string }>;
  };
}

/** XML-escape, so a rendered template cannot add elements to the TwiML. */
export function escapeXml(value: string): string {
  return value
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&apos;');
}

/**
 * The TwiML for a spoken one-time code.
 *
 * Said twice with a pause between, because a code heard once over a phone line
 * is a code written down wrong. `<Say>` reads digits individually when they are
 * spaced, which is why the caller renders the code with spaces rather than this
 * adapter guessing at the message's shape.
 */
export function otpTwiml(message: string): string {
  const spoken = escapeXml(message);
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Pause length="1"/><Say voice="alice">${spoken}</Say><Pause length="1"/><Say voice="alice">${spoken}</Say></Response>`;
}

@Injectable()
export class TwilioAdapter implements SmsProvider, VoiceProvider {
  readonly name = 'twilio';
  private readonly logger = new Logger(TwilioAdapter.name);
  private client: TwilioLikeClient | undefined;

  /**
   * @param clientFactory injected by the tests. A factory rather than an
   * instance so a process that never sends an SMS never opens an agent.
   * `@Optional()`, so Nest passes `undefined` and the default applies rather
   * than trying to resolve a function type it has no token for.
   */
  constructor(
    private readonly env: EnvService,
    @Optional()
    private readonly clientFactory: (sid: string, token: string) => TwilioLikeClient = (
      sid,
      token,
    ) => twilio(sid, token),
  ) {}

  /**
   * SMS credentials are required by `messagingEnv`, so this is true wherever the
   * schema validated — which is the honest answer: a deployment that could not
   * send an SMS could not boot.
   */
  isConfigured(): boolean {
    return this.env.get('TWILIO_ACCOUNT_SID').length > 0;
  }

  /** Voice needs a caller id of its own, and that one is optional. */
  canCall(): boolean {
    return this.env.optional('TWILIO_VOICE_FROM_NUMBER') !== undefined;
  }

  async send(message: OutboundSms): Promise<ProviderSendResult> {
    const result = await this.twilio().messages.create({
      to: message.to,
      body: message.body,
      // A template that names its own sender overrides the pool — an
      // alphanumeric sender id in the countries that require one.
      ...(message.from === undefined
        ? { messagingServiceSid: this.env.get('TWILIO_MESSAGING_SERVICE_SID') }
        : { from: message.from }),
    });
    return { messageId: result.sid };
  }

  async call(message: OutboundVoice): Promise<ProviderSendResult> {
    const from = this.env.optional('TWILIO_VOICE_FROM_NUMBER');
    if (from === undefined) {
      throw new Error(
        'TWILIO_VOICE_FROM_NUMBER is not set, so the voice OTP fallback is unavailable.',
      );
    }

    const result = await this.twilio().calls.create({
      to: message.to,
      from,
      twiml: otpTwiml(message.message),
    });
    return { messageId: result.sid };
  }

  private twilio(): TwilioLikeClient {
    if (this.client === undefined) {
      this.client = this.clientFactory(
        this.env.get('TWILIO_ACCOUNT_SID'),
        this.env.get('TWILIO_AUTH_TOKEN'),
      );
      this.logger.log('Twilio client configured');
    }
    return this.client;
  }
}
