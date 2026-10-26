/**
 * Telnyx TeXML for the AI receptionist and P101d's call-tracking numbers
 * (TASK-111 · `AIP-1`; ADR-175 §5, superseding ADR-133 §2's Twilio adapter).
 *
 * TeXML is Telnyx's TwiML-compatible markup, and its callbacks are form posts
 * with the parameters Twilio's carried (`CallSid`, `From`, `To`,
 * `SpeechResult`, `Digits`, `DialCallStatus`, `CallStatus`, `CallDuration`,
 * `RecordingSid`, `RecordingStatus`, `AccountSid` — Telnyx's webhook event
 * catalogue, read 2026-10-25), so `TelephonyEvent` and the call machine are
 * unchanged. What differs is all here:
 *
 * - **A number is its own TeXML application.** Telnyx keeps the voice URL on
 *   the application a number belongs to, so provisioning creates one
 *   (`POST /texml_applications`: the number's voice and status URLs, both
 *   POSTed, and `TELNYX_OUTBOUND_VOICE_PROFILE_ID` so `<Dial>` reaches the
 *   PSTN), then orders a number a search returned (`GET
 *   /available_phone_numbers`, `POST /number_orders` with that application as
 *   `connection_id`). `providerRef` is `<application id>/<E.164>`; a release
 *   deletes the number (found by `filter[phone_number]`) and then the
 *   application.
 * - **A webhook is Telnyx's** when its Ed25519 signature verifies over the raw
 *   body inside the 300 s window (`verifyTelnyxSignature`). The URL is not
 *   signed, but it is still rebuilt from `TELNYX_VOICE_WEBHOOK_BASE_URL` for
 *   every action this adapter renders.
 * - **TeXML is built by hand** (`common/telnyx/texml.ts`): every string is
 *   escaped, so a model's reply can say anything and add nothing to the flow.
 *   `<Say>` inside `<Gather>` lets a caller talk over it. Telnyx documents no
 *   `actionOnEmptyResult`, so a `<Redirect>` to the same turn URL follows every
 *   `<Gather>`: silence is still a turn with no speech, whichever way Telnyx
 *   treats an empty gather. Recording is `<Start><Recording>`, both tracks,
 *   MP3, with a status callback that reports the recording's id.
 * - **A recording** is named by the `AccountSid` and `RecordingSid` of its
 *   *signed* callback, both UUIDs, stored as `<account>/<recording>`, and
 *   fetched and deleted through the TeXML REST API
 *   (`/texml/Accounts/{account}/Recordings/{sid}.json`); the audio is the
 *   resource's `media_url`, over `https` only, and the API key is sent with it
 *   only when that URL is Telnyx's own API host. Never a URL a callback
 *   carried. A 404 on any removal is "already gone".
 */

import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import type { CallAction, ReceptionistWebhookEvent } from '@jeiger/contracts';

import {
  TELNYX_API_BASE,
  TelnyxApi,
  TelnyxApiError,
  dataOf,
  type TelnyxFetch,
} from '../../../../common/telnyx/telnyx-api.js';
import {
  telnyxPublicKey,
  verifyTelnyxSignature,
} from '../../../../common/telnyx/telnyx-signature.js';
import { texmlDocument, texmlElement, texmlText } from '../../../../common/telnyx/texml.js';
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
  type TelephonyDelivery,
  type TelephonyEvent,
} from './telephony.port.js';

/** `fetch`, narrowed to what the recording download needs. */
export type RecordingFetch = (
  url: string,
  init: { headers: Record<string, string> },
) => Promise<{ ok: boolean; status: number; arrayBuffer(): Promise<ArrayBuffer> }>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const E164 = /^\+[1-9]\d{1,14}$/u;
/** A TeXML application id: Telnyx's are numeric strings. */
const APPLICATION_ID = /^\d{1,32}$/u;
const ENDED_STATUSES = new Set(['completed', 'busy', 'failed', 'no-answer', 'canceled']);
const API_HOST = new URL(TELNYX_API_BASE).host;

@Injectable()
export class TelnyxVoiceAdapter implements TelephonyAdapter, OnModuleInit {
  readonly name = 'telnyx';
  private readonly logger = new Logger(TelnyxVoiceAdapter.name);
  private client: TelnyxApi | undefined;

  /**
   * @param fetchFn, @param download and @param now are injected by the tests;
   * `@Optional()` so Nest passes `undefined` and the defaults apply.
   */
  constructor(
    private readonly env: EnvService,
    private readonly registry: TelephonyRegistry,
    @Optional() private readonly fetchFn?: TelnyxFetch,
    @Optional() private readonly download: RecordingFetch = async (url, init) => fetch(url, init),
    @Optional() private readonly now: () => number = Date.now,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  isConfigured(): boolean {
    const { credentials, webhookBase } = this.readiness();
    return credentials && webhookBase;
  }

  /**
   * Credentials are the API key, the public key webhooks are verified with, and
   * the outbound voice profile a number's application dials through — all three
   * optional (ADR-175 §1), so this can honestly read "no".
   */
  readiness(): { credentials: boolean; webhookBase: boolean } {
    return {
      credentials:
        this.env.optional('TELNYX_API_KEY') !== undefined &&
        this.env.optional('TELNYX_PUBLIC_KEY') !== undefined &&
        this.env.optional('TELNYX_OUTBOUND_VOICE_PROFILE_ID') !== undefined,
      webhookBase: this.env.optional('TELNYX_VOICE_WEBHOOK_BASE_URL') !== undefined,
    };
  }

  webhookUrl(event: ReceptionistWebhookEvent): string {
    return this.underBase(event);
  }

  trackingWebhookUrl(event: CallTrackingWebhookEvent): string {
    return this.underBase(`tracking/${event}`);
  }

  private underBase(path: string): string {
    const base = this.env.optional('TELNYX_VOICE_WEBHOOK_BASE_URL');
    if (base === undefined) {
      throw new TelephonyUnavailableError('TELNYX_VOICE_WEBHOOK_BASE_URL is not set.');
    }
    return `${base}/${path}`;
  }

  async provisionNumber(request: ProvisionRequest): Promise<ProvisionedNumber> {
    const telnyx = this.telnyx();
    const profile = this.env.optional('TELNYX_OUTBOUND_VOICE_PROFILE_ID');
    if (profile === undefined) {
      throw new TelephonyUnavailableError('TELNYX_OUTBOUND_VOICE_PROFILE_ID is not set.');
    }

    const found = await telnyx.request('GET', '/available_phone_numbers', {
      query: [
        ['filter[country_code]', request.country],
        ['filter[phone_number_type]', 'local'],
        ['filter[features][]', 'voice'],
        ...(request.areaCode === undefined
          ? []
          : ([['filter[national_destination_code]', String(request.areaCode)]] as const)),
        ['filter[limit]', '1'],
      ],
    });
    const [candidate] = list(dataOf(found));
    const number = stringField(candidate, 'phone_number');
    if (number === undefined || !E164.test(number)) {
      throw new TelephonyUnavailableError(
        `No number is available in ${request.country}${request.areaCode === undefined ? '' : ` (${String(request.areaCode)})`}.`,
      );
    }

    const created = await telnyx.request('POST', '/texml_applications', {
      json: {
        friendly_name: `jeiger ${number}`,
        voice_url: request.voiceUrl,
        voice_method: 'post',
        status_callback: request.statusUrl,
        status_callback_method: 'post',
        outbound: { outbound_voice_profile_id: profile },
      },
    });
    const application = stringField(dataOf(created), 'id');
    if (application === undefined || !APPLICATION_ID.test(application)) {
      throw new Error('Telnyx created a TeXML application without an id.');
    }

    try {
      const ordered = await telnyx.request('POST', '/number_orders', {
        json: { phone_numbers: [{ phone_number: number }], connection_id: application },
      });
      if (stringField(dataOf(ordered), 'status') === 'failure') {
        throw new TelephonyUnavailableError(
          `Telnyx refused the order for a number in ${request.country}.`,
        );
      }
    } catch (error) {
      // An application with no number is a leftover nobody would find: remove it.
      await gone(telnyx.request('DELETE', `/texml_applications/${application}`)).catch(
        () => undefined,
      );
      throw error;
    }
    this.logger.log(`provisioned a voice number (application ${application})`);
    return { number, providerRef: `${application}/${number}` };
  }

  async releaseNumber(providerRef: string): Promise<void> {
    const [application, number] = providerRef.split('/');
    if (
      application === undefined ||
      number === undefined ||
      !APPLICATION_ID.test(application) ||
      !E164.test(number)
    ) {
      throw new Error('Not a Telnyx number reference.');
    }
    const telnyx = this.telnyx();
    const owned = await telnyx.request('GET', '/phone_numbers', {
      // "Requires at least three digits. Non-numerical characters will result in no values."
      query: [['filter[phone_number]', number.slice(1)]],
    });
    for (const row of list(dataOf(owned))) {
      const id = stringField(row, 'id');
      if (id === undefined || stringField(row, 'phone_number') !== number) continue;
      // oxlint-disable-next-line no-await-in-loop -- one number, at most a handful of rows.
      await gone(telnyx.request('DELETE', `/phone_numbers/${encodeURIComponent(id)}`));
    }
    await gone(telnyx.request('DELETE', `/texml_applications/${application}`));
  }

  verify(delivery: TelephonyDelivery): boolean {
    const configured = this.env.optional('TELNYX_PUBLIC_KEY');
    const key = configured === undefined ? null : telnyxPublicKey(configured);
    if (key === null) return false;
    return verifyTelnyxSignature(key, delivery.headers, delivery.rawBody, this.now());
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
        // A withheld caller arrives as anything but a number (a SIP URI, a
        // name); only an E.164 shape is one anybody can call back (q894).
        const callable = nonEmpty(from) && E164.test(from);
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
        const account = params.AccountSid;
        const recording = params.RecordingSid;
        if (
          !nonEmpty(callRef) ||
          !nonEmpty(account) ||
          !nonEmpty(recording) ||
          !UUID.test(account) ||
          !UUID.test(recording)
        ) {
          return null;
        }
        return {
          type: 'recording',
          callRef,
          recordingRef: `${account}/${recording}`,
          completed: params.RecordingStatus === 'completed',
        };
      }
    }
  }

  render(actions: readonly CallAction[], context: RenderContext): RenderedResponse {
    const query = context.callId === null ? '' : `?call=${encodeURIComponent(context.callId)}`;
    const verbs: string[] = [];
    for (const action of actions) {
      switch (action.type) {
        case 'say':
          verbs.push(say(action.line.locale, action.line.text, context));
          break;
        case 'gather': {
          const turn = `${this.webhookUrl('turn')}${query}`;
          verbs.push(
            texmlElement(
              'Gather',
              {
                input: action.input,
                action: turn,
                timeout: action.timeoutSeconds,
                ...(action.input === 'speech'
                  ? { language: action.locale }
                  : { numDigits: action.numDigits ?? 1 }),
              },
              action.prompt.map((line) => say(line.locale, line.text, context)),
            ),
            // Silence is a turn too (the header).
            texmlElement('Redirect', { method: 'POST' }, texmlText(turn)),
          );
          break;
        }
        case 'dial':
          verbs.push(
            texmlElement(
              'Dial',
              {
                action: `${this.webhookUrl('dial')}${query}`,
                method: 'POST',
                timeout: action.timeoutSeconds,
                answerOnBridge: true,
              },
              texmlElement('Number', {}, texmlText(action.number)),
            ),
          );
          break;
        case 'record':
          verbs.push(
            texmlElement(
              'Start',
              {},
              texmlElement('Recording', {
                recordingStatusCallback: `${this.webhookUrl('recording')}${query}`,
                recordingStatusCallbackMethod: 'POST',
                recordingStatusCallbackEvent: 'completed',
                track: 'both',
                format: 'mp3',
              }),
            ),
          );
          break;
        case 'hangup':
          verbs.push(texmlElement('Hangup'));
          break;
        case 'reject':
          verbs.push(texmlElement('Reject', { reason: 'rejected' }));
          break;
      }
    }
    return { contentType: 'text/xml', body: texmlDocument(verbs) };
  }

  async fetchRecording(recordingRef: string): Promise<RecordingAudio> {
    const path = recordingPath(recordingRef);
    const resource = await this.telnyx().request('GET', path);
    const media = stringField(resource, 'media_url');
    if (media === undefined) throw new Error('Telnyx returned a recording without a media URL.');
    let url: URL;
    try {
      url = new URL(media);
    } catch {
      throw new Error('Telnyx returned a recording whose media URL is not a URL.');
    }
    if (url.protocol !== 'https:') throw new Error('A recording is fetched over https only.');
    const headers: Record<string, string> =
      url.host === API_HOST ? { authorization: `Bearer ${this.apiKey()}` } : {};
    const answer = await this.download(url.toString(), { headers });
    if (!answer.ok) throw new Error(`Telnyx answered ${String(answer.status)} for a recording.`);
    return { data: Buffer.from(await answer.arrayBuffer()), mimeType: 'audio/mpeg' };
  }

  async deleteRecording(recordingRef: string): Promise<void> {
    await gone(this.telnyx().request('DELETE', recordingPath(recordingRef)));
  }

  private apiKey(): string {
    const key = this.env.optional('TELNYX_API_KEY');
    if (key === undefined) throw new TelephonyUnavailableError('TELNYX_API_KEY is not set.');
    return key;
  }

  private telnyx(): TelnyxApi {
    this.client ??= new TelnyxApi(this.apiKey(), this.fetchFn);
    return this.client;
  }
}

/** `<account>/<recording>` → the TeXML REST path, both halves held to UUIDs. */
function recordingPath(recordingRef: string): string {
  const [account, recording] = recordingRef.split('/');
  if (
    account === undefined ||
    recording === undefined ||
    !UUID.test(account) ||
    !UUID.test(recording)
  ) {
    throw new Error('Not a Telnyx recording reference.');
  }
  return `/texml/Accounts/${account}/Recordings/${recording}.json`;
}

function say(locale: string, text: string, context: RenderContext): string {
  const voice = context.voiceFor(locale);
  return texmlElement(
    'Say',
    { ...(voice === undefined ? {} : { voice }), language: locale },
    texmlText(text),
  );
}

function nonEmpty(value: string | undefined): value is string {
  return typeof value === 'string' && value.length > 0;
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringField(value: unknown, key: string): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === 'string' && field.length > 0 ? field : undefined;
}

/** A removal of something already removed is done, not failed. */
async function gone(removal: Promise<unknown>): Promise<void> {
  try {
    await removal;
  } catch (error) {
    if (error instanceof TelnyxApiError && error.status === 404) return;
    throw error;
  }
}
