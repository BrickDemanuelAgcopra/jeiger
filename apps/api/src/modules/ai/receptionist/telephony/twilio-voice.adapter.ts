/**
 * Twilio Programmable Voice for the AI receptionist (P99a · `AIP-1`; ADR-133
 * §2). The one adapter that ships, over the SDK the notification module
 * already uses (`twilio` 6.1.2) and the same account credentials.
 *
 * - **A number** is bought with `availablePhoneNumbers(country).local.list`
 *   then `incomingPhoneNumbers.create`, its voice and status webhooks pointed
 *   at `TWILIO_VOICE_WEBHOOK_BASE_URL`; released with `.remove()`.
 * - **A webhook** is Twilio's only if `X-Twilio-Signature` verifies with the
 *   SDK's `validateRequest` over the URL it called — rebuilt from the
 *   configured base, never read from a request that crossed a proxy (P97b's
 *   rule for the SMS webhook).
 * - **TwiML** is built with the SDK's `VoiceResponse`, which escapes every
 *   string it is given, so a model's reply can say anything and add nothing to
 *   the call flow. `<Say>` inside `<Gather>` lets a caller talk over it.
 *   Recording is `<Start><Recording>` — the whole call from that point, both
 *   tracks — with a status callback that reports the recording's id.
 * - **A recording** is fetched as MP3 from the REST API by its `RE…` id with
 *   the account's credentials — never from a URL a webhook carried, which
 *   would let a forged parameter aim this process at any host — and deleted
 *   with `.remove()`. A 404 on either removal is "already gone".
 */

import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import type { CallAction, ReceptionistWebhookEvent } from '@jeiger/contracts';
import twilio from 'twilio';

import { EnvService } from '../../../../env/env.service.js';
import {
  TelephonyRegistry,
  TelephonyUnavailableError,
  type CallTrackingWebhookEvent,
  type ProvisionRequest,
  type ProvisionedNumber,
  type RecordingAudio,
  type RenderContext,
  type RenderedResponse,
  type TelephonyAdapter,
  type TelephonyEvent,
} from './telephony.port.js';

type VoiceResponse = InstanceType<typeof twilio.twiml.VoiceResponse>;
type GatherLanguage = NonNullable<Parameters<VoiceResponse['gather']>[0]>['language'];
type SayAttributes = Exclude<Parameters<VoiceResponse['say']>[0], string>;

/** The slice of the Twilio client this adapter uses; the tests supply a fake. */
export interface TwilioVoiceClient {
  availablePhoneNumbers(country: string): {
    readonly local: {
      list(options: {
        areaCode?: number;
        voiceEnabled?: boolean;
        limit?: number;
      }): Promise<readonly { phoneNumber: string }[]>;
    };
  };
  readonly incomingPhoneNumbers: ((sid: string) => { remove(): Promise<boolean> }) & {
    create(options: {
      phoneNumber: string;
      voiceUrl: string;
      voiceMethod: string;
      statusCallback: string;
      statusCallbackMethod: string;
    }): Promise<{ sid: string; phoneNumber: string }>;
  };
  recordings(sid: string): { remove(): Promise<boolean> };
}

/** `fetch`, narrowed to what the recording download needs. */
export type RecordingFetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

const RECORDING_SID = /^RE[0-9a-f]{32}$/u;
const NUMBER_SID = /^PN[0-9a-f]{32}$/u;
const ENDED_STATUSES = new Set(['completed', 'busy', 'failed', 'no-answer', 'canceled']);

@Injectable()
export class TwilioVoiceAdapter implements TelephonyAdapter, OnModuleInit {
  readonly name = 'twilio';
  private readonly logger = new Logger(TwilioVoiceAdapter.name);
  private client: TwilioVoiceClient | undefined;

  /**
   * @param clientFactory and @param download are injected by the tests;
   * `@Optional()` so Nest passes `undefined` and the defaults apply.
   */
  constructor(
    private readonly env: EnvService,
    private readonly registry: TelephonyRegistry,
    @Optional()
    private readonly clientFactory: (sid: string, token: string) => TwilioVoiceClient = (
      sid,
      token,
    ) => twilio(sid, token),
    @Optional() private readonly download: RecordingFetch = async (url, init) => fetch(url, init),
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  isConfigured(): boolean {
    const { credentials, webhookBase } = this.readiness();
    return credentials && webhookBase;
  }

  readiness(): { credentials: boolean; webhookBase: boolean } {
    return {
      credentials: this.env.get('TWILIO_ACCOUNT_SID').length > 0,
      webhookBase: this.env.optional('TWILIO_VOICE_WEBHOOK_BASE_URL') !== undefined,
    };
  }

  webhookUrl(event: ReceptionistWebhookEvent): string {
    return this.underBase(event);
  }

  trackingWebhookUrl(event: CallTrackingWebhookEvent): string {
    return this.underBase(`tracking/${event}`);
  }

  private underBase(path: string): string {
    const base = this.env.optional('TWILIO_VOICE_WEBHOOK_BASE_URL');
    if (base === undefined)
      throw new TelephonyUnavailableError('TWILIO_VOICE_WEBHOOK_BASE_URL is not set.');
    return `${base}/${path}`;
  }

  async provisionNumber(request: ProvisionRequest): Promise<ProvisionedNumber> {
    const client = this.twilio();
    const [candidate] = await client.availablePhoneNumbers(request.country).local.list({
      ...(request.areaCode === undefined ? {} : { areaCode: request.areaCode }),
      voiceEnabled: true,
      limit: 1,
    });
    if (candidate === undefined) {
      throw new TelephonyUnavailableError(
        `No number is available in ${request.country}${request.areaCode === undefined ? '' : ` (${request.areaCode})`}.`,
      );
    }
    const bought = await client.incomingPhoneNumbers.create({
      phoneNumber: candidate.phoneNumber,
      voiceUrl: request.voiceUrl,
      voiceMethod: 'POST',
      statusCallback: request.statusUrl,
      statusCallbackMethod: 'POST',
    });
    this.logger.log(`provisioned a voice number (${bought.sid})`);
    return { number: bought.phoneNumber, providerRef: bought.sid };
  }

  async releaseNumber(providerRef: string): Promise<void> {
    if (!NUMBER_SID.test(providerRef)) throw new Error('Not a Twilio number id.');
    await gone(this.twilio().incomingPhoneNumbers(providerRef).remove());
  }

  verify(
    url: string,
    params: Readonly<Record<string, string>>,
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): boolean {
    const signature = headers['x-twilio-signature'];
    if (typeof signature !== 'string' || signature.length === 0) return false;
    return twilio.validateRequest(this.env.get('TWILIO_AUTH_TOKEN'), signature, url, { ...params });
  }

  parse(
    event: ReceptionistWebhookEvent,
    params: Readonly<Record<string, string>>,
  ): TelephonyEvent | null {
    switch (event) {
      case 'incoming': {
        const callRef = params.CallSid;
        const to = params.To;
        if (!nonEmpty(callRef) || !nonEmpty(to)) return null;
        const from = params.From;
        // A withheld caller id does not arrive as a number; only an E.164 shape
        // is one anybody can call back (PRD §12 q894 on how vendors report it).
        const callable = nonEmpty(from) && /^\+[1-9]\d{1,14}$/u.test(from);
        return { type: 'incoming', callRef, from: callable ? from : null, to };
      }
      case 'turn': {
        const speech = params.SpeechResult;
        const digits = params.Digits;
        return {
          type: 'turn',
          speech: nonEmpty(speech) ? speech : null,
          digits: nonEmpty(digits) && /^[0-9*#]{1,10}$/u.test(digits) ? digits : null,
        };
      }
      case 'dial':
        return { type: 'dial', answered: params.DialCallStatus === 'completed' };
      case 'status': {
        const callRef = params.CallSid;
        if (!nonEmpty(callRef)) return null;
        const duration = Number.parseInt(params.CallDuration ?? '', 10);
        return {
          type: 'status',
          callRef,
          ended: ENDED_STATUSES.has(params.CallStatus ?? ''),
          durationSeconds: Number.isInteger(duration) && duration >= 0 ? duration : null,
        };
      }
      case 'recording': {
        const callRef = params.CallSid;
        const recordingRef = params.RecordingSid;
        if (!nonEmpty(callRef) || !nonEmpty(recordingRef) || !RECORDING_SID.test(recordingRef)) {
          return null;
        }
        return {
          type: 'recording',
          callRef,
          recordingRef,
          completed: params.RecordingStatus === 'completed',
        };
      }
    }
  }

  render(actions: readonly CallAction[], context: RenderContext): RenderedResponse {
    const response = new twilio.twiml.VoiceResponse();
    const query = context.callId === null ? '' : `?call=${encodeURIComponent(context.callId)}`;
    for (const action of actions) {
      switch (action.type) {
        case 'say':
          response.say(sayAttributes(action.line.locale, context), action.line.text);
          break;
        case 'gather': {
          const gather = response.gather({
            input: [action.input],
            action: `${this.webhookUrl('turn')}${query}`,
            method: 'POST',
            timeout: action.timeoutSeconds,
            actionOnEmptyResult: true,
            ...(action.input === 'speech'
              ? { language: action.locale as GatherLanguage, speechTimeout: 'auto' }
              : { numDigits: action.numDigits ?? 1 }),
          });
          for (const line of action.prompt) {
            gather.say(sayAttributes(line.locale, context), line.text);
          }
          break;
        }
        case 'dial':
          response
            .dial({
              action: `${this.webhookUrl('dial')}${query}`,
              method: 'POST',
              timeout: action.timeoutSeconds,
              answerOnBridge: true,
            })
            .number(action.number);
          break;
        case 'record':
          response.start().recording({
            recordingStatusCallback: `${this.webhookUrl('recording')}${query}`,
            recordingStatusCallbackMethod: 'POST',
            recordingStatusCallbackEvent: ['completed'],
            track: 'both',
          });
          break;
        case 'hangup':
          response.hangup();
          break;
        case 'reject':
          response.reject({ reason: 'rejected' });
          break;
      }
    }
    return { contentType: 'text/xml', body: response.toString() };
  }

  async fetchRecording(recordingRef: string): Promise<RecordingAudio> {
    if (!RECORDING_SID.test(recordingRef)) throw new Error('Not a Twilio recording id.');
    const sid = this.env.get('TWILIO_ACCOUNT_SID');
    const token = this.env.get('TWILIO_AUTH_TOKEN');
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Recordings/${recordingRef}.mp3`;
    const answer = await this.download(url, {
      headers: { authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` },
    });
    if (!answer.ok) throw new Error(`Twilio answered ${answer.status} for a recording.`);
    return { data: Buffer.from(await answer.arrayBuffer()), mimeType: 'audio/mpeg' };
  }

  async deleteRecording(recordingRef: string): Promise<void> {
    if (!RECORDING_SID.test(recordingRef)) throw new Error('Not a Twilio recording id.');
    await gone(this.twilio().recordings(recordingRef).remove());
  }

  private twilio(): TwilioVoiceClient {
    if (this.client === undefined) {
      this.client = this.clientFactory(
        this.env.get('TWILIO_ACCOUNT_SID'),
        this.env.get('TWILIO_AUTH_TOKEN'),
      );
    }
    return this.client;
  }
}

function sayAttributes(locale: string, context: RenderContext): SayAttributes {
  const voice = context.voiceFor(locale);
  return {
    language: locale as SayAttributes['language'],
    ...(voice === undefined ? {} : { voice: voice as SayAttributes['voice'] }),
  };
}

function nonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** A removal of something already removed is done, not failed. */
async function gone(removal: Promise<boolean>): Promise<void> {
  try {
    await removal;
  } catch (error) {
    if ((error as { status?: unknown }).status === 404) return;
    throw error;
  }
}
