/**
 * The Programmable Voice provider abstraction (P99a · `AIP-1`; feature map §23
 * Super Admin "telephony provider"; ADR-133 §2).
 *
 * The receptionist speaks in the provider-neutral `CallAction` vocabulary of
 * `@jeiger/contracts`; an adapter is everything vendor-shaped about a phone
 * call: buying and releasing a number, checking that a webhook really came
 * from the vendor, reading its parameters into a {@link TelephonyEvent},
 * rendering actions into the vendor's markup, and fetching and deleting a
 * recording. A second vendor is a file and one line in the module; nothing
 * else names one.
 *
 * `TelephonyRegistry` is the `OrderingRegistry`/`PosRegistry` shape: the
 * registered adapters ∩ `receptionist.telephony_providers`, first configured
 * one preferred for a new number. A number keeps answering through the
 * adapter that provisioned it even after an operator stops offering that
 * provider — a number people already dial is not switched off by a list.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { CallAction, ReceptionistWebhookEvent } from '@jeiger/contracts';

import { ConfigStore } from '../../../config/config-store.service.js';

/** P101d · the two events a tracking number's webhook hears: a call arriving, and its end. */
export const CALL_TRACKING_WEBHOOK_EVENTS = ['incoming', 'status'] as const;
export type CallTrackingWebhookEvent = (typeof CALL_TRACKING_WEBHOOK_EVENTS)[number];

/** Provisioning a number: where it is, and where its calls go. */
export interface ProvisionRequest {
  /** ISO-3166-1 alpha-2 of the listing. */
  readonly country: string;
  readonly areaCode?: number | undefined;
  /** The absolute URL a call to the number is posted to (`…/incoming`). */
  readonly voiceUrl: string;
  /** The absolute URL the call's lifecycle is posted to (`…/status`). */
  readonly statusUrl: string;
}

export interface ProvisionedNumber {
  /** E.164. */
  readonly number: string;
  /** The vendor's id for the number — what releases it. */
  readonly providerRef: string;
}

/** A webhook, read into what the receptionist needs and nothing else. */
export type TelephonyEvent =
  | {
      readonly type: 'incoming';
      readonly callRef: string;
      /** E.164, or `null` when the caller withheld it. */
      readonly from: string | null;
      readonly to: string;
    }
  | { readonly type: 'turn'; readonly speech: string | null; readonly digits: string | null }
  | { readonly type: 'dial'; readonly answered: boolean }
  | {
      readonly type: 'status';
      readonly callRef: string;
      readonly ended: boolean;
      readonly durationSeconds: number | null;
    }
  | {
      readonly type: 'recording';
      readonly callRef: string;
      readonly recordingRef: string;
      readonly completed: boolean;
    };

/**
 * One webhook as it arrived: what a vendor's signature can cover. Twilio signed
 * the URL and the parameters; Telnyx signs the raw body and a timestamp header
 * (ADR-175 §3), which is why the bytes travel too.
 */
export interface TelephonyDelivery {
  /** The exact URL it called, rebuilt from configuration and the request's own query string. */
  readonly url: string;
  readonly params: Readonly<Record<string, string>>;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** `request.rawBody`, kept by `bootstrap.ts`; never a re-serialised parse. */
  readonly rawBody: Buffer | undefined;
}

/** How the actions go back to the vendor. */
export interface RenderContext {
  /** Our call id, carried on every callback URL so a turn finds its row. */
  readonly callId: string | null;
  /** The provider's voice id for a locale, from `receptionist.voices`. */
  readonly voiceFor: (locale: string) => string | undefined;
}

export interface RenderedResponse {
  readonly contentType: string;
  readonly body: string;
}

export interface RecordingAudio {
  readonly data: Buffer;
  readonly mimeType: string;
}

/**
 * The two halves of {@link TelephonyAdapter.isConfigured}, apart (P99d): the
 * admin console says which one is missing, because they have different
 * remedies — an account secret versus a public URL the provider can reach.
 */
export interface TelephonyReadiness {
  /** The account credentials are present. Nothing here checks they are valid. */
  readonly credentials: boolean;
  /** The public base the provider posts webhooks to is deployed. */
  readonly webhookBase: boolean;
}

export interface TelephonyAdapter {
  /** The key `receptionist.telephony_providers` lists and the webhook path carries. */
  readonly name: string;
  /** Credentials and the public webhook base are deployed: both halves of {@link readiness}. */
  isConfigured(): boolean;
  readiness(): TelephonyReadiness;
  /** The absolute URL of one webhook event, which is also what the vendor signs. */
  webhookUrl(event: ReceptionistWebhookEvent): string;
  /**
   * P101d · the absolute URL of a **call-tracking** number's webhook
   * (`modules/ads`, ADR-144): a number bought for an advertiser, whose calls
   * are forwarded and counted rather than answered — beside the receptionist's
   * under the same public base, so one deployment setting serves both.
   */
  trackingWebhookUrl(event: CallTrackingWebhookEvent): string;
  provisionNumber(request: ProvisionRequest): Promise<ProvisionedNumber>;
  releaseNumber(providerRef: string): Promise<void>;
  /** `true` when the delivery is the vendor's, by whatever its scheme signs. */
  verify(delivery: TelephonyDelivery): boolean;
  /** `null` when the parameters are not a well-formed event of that kind. */
  parse(
    event: ReceptionistWebhookEvent,
    params: Readonly<Record<string, string>>,
  ): TelephonyEvent | null;
  render(actions: readonly CallAction[], context: RenderContext): RenderedResponse;
  fetchRecording(recordingRef: string): Promise<RecordingAudio>;
  /** Idempotent: a recording already gone is not an error. */
  deleteRecording(recordingRef: string): Promise<void>;
}

/** No adapter is registered or configured for this deployment. */
export class TelephonyUnavailableError extends Error {
  constructor(message = 'No telephony provider is configured.') {
    super(message);
    this.name = 'TelephonyUnavailableError';
  }
}

@Injectable()
export class TelephonyRegistry {
  private readonly logger = new Logger(TelephonyRegistry.name);
  private readonly adapters = new Map<string, TelephonyAdapter>();

  constructor(private readonly config: ConfigStore) {}

  /** A duplicate name replaces the earlier adapter (the analytics registry's posture). */
  register(adapter: TelephonyAdapter): void {
    if (this.adapters.has(adapter.name)) {
      this.logger.warn(`telephony adapter ${adapter.name} registered twice; the later one wins`);
    }
    this.adapters.set(adapter.name, adapter);
  }

  /** The adapter a webhook path or a stored number names, whatever the config offers. */
  byName(name: string): TelephonyAdapter | undefined {
    return this.adapters.get(name);
  }

  /** Registered ∩ configured ∩ offered, in the operator's order. */
  async available(): Promise<TelephonyAdapter[]> {
    const offered = await this.config.get('receptionist.telephony_providers');
    return offered
      .map((name) => this.adapters.get(name))
      .filter(
        (adapter): adapter is TelephonyAdapter => adapter !== undefined && adapter.isConfigured(),
      );
  }

  /**
   * Every provider an operator could mean — listed in the config row or
   * implemented in this build — in the row's order, then the unlisted ones
   * (P99d's console; a number keeps answering through an unlisted adapter).
   */
  async catalogue(): Promise<
    {
      readonly key: string;
      readonly listed: boolean;
      readonly adapter: TelephonyAdapter | undefined;
    }[]
  > {
    const offered = await this.config.get('receptionist.telephony_providers');
    const unlisted = [...this.adapters.keys()].filter((name) => !offered.includes(name)).toSorted();
    return [
      ...offered.map((key) => ({ key, listed: true, adapter: this.adapters.get(key) })),
      ...unlisted.map((key) => ({ key, listed: false, adapter: this.adapters.get(key) })),
    ];
  }

  /** The adapter a new number is bought from. */
  async preferred(): Promise<TelephonyAdapter> {
    const [first] = await this.available();
    if (first === undefined) throw new TelephonyUnavailableError();
    return first;
  }
}
