/**
 * The push channel's two transports, behind one narrow port (`NOT-1`, P34).
 *
 * `PushProvider` in `provider.types.ts` is what the processor calls: one
 * `send()` for the whole channel. But push has **two vendors decided by the
 * device, not by the deployment** — an iPhone can only be reached through APNs
 * and an Android handset only through FCM — which is unlike email, where three
 * adapters are three interchangeable routes to the same address and
 * `EmailProviderRegistry` fails over between them. Failing over from FCM to
 * APNs would be sending an Android token to Apple.
 *
 * So the shape is a fan-out rather than a registry: `PushAdapter` splits the
 * targets by platform and hands each group to the transport that can reach it.
 * This file is the seam between those two jobs.
 *
 * ## Why a transport returns outcomes instead of throwing
 *
 * Every other adapter in this module throws on failure, because a vendor
 * failure is exactly a BullMQ retry. A push is different in one respect: it
 * goes to *several* devices, and "three delivered and one token is dead" is the
 * normal case, not an error. A transport that threw would lose the three
 * successes and retry them; one that swallowed would hide the dead token
 * forever. So a transport reports per-token outcomes and `PushAdapter` decides
 * what the *job* did — which is where the throw still happens.
 *
 * `unregistered` is the distinction the pruning depends on, and it is
 * deliberately narrow: it means *this token will never work again* (FCM
 * `UNREGISTERED`, APNs `410 Gone` or `BadDeviceToken`), not "this attempt
 * failed". Marking a row dead on a 503 would silently unsubscribe a phone
 * because Apple had a bad minute.
 */

import type { PushPlatform } from '@jeiger/contracts';

import type { PushTarget } from '../notification.types.js';
import type { OutboundPush } from './provider.types.js';

/** What happened to one device. */
export interface PushDelivery {
  readonly token: string;
  readonly ok: boolean;
  /** The vendor's id for the message, when it gives one. */
  readonly messageId?: string | undefined;
  /**
   * True only when the vendor says this token is permanently gone. A transient
   * failure is `ok: false` with `unregistered: false`, which retries.
   */
  readonly unregistered: boolean;
  readonly error?: string | undefined;
}

/**
 * What a push *says*, without who it goes to.
 *
 * A transport is handed its targets as a separate argument — the ones
 * `PushAdapter` decided belong to it — so carrying `tokens` in the message too
 * would be two lists that can disagree, and the one an adapter happened to read
 * would decide who got the notification.
 */
export type PushContent = Omit<OutboundPush, 'tokens'>;

/** One vendor, reachable for one platform. */
export interface PushTransport {
  /** `fcm` or `apns`; recorded in `notification_log.provider`. */
  readonly name: string;
  /** The platform whose tokens this transport can reach. */
  readonly platform: PushPlatform;
  /** Whether this deployment has the credentials to send. */
  isConfigured(): boolean;
  send(message: PushContent, targets: readonly PushTarget[]): Promise<readonly PushDelivery[]>;
}

/**
 * The HTTP call a transport makes, as a function.
 *
 * Injected so the adapters' tests need no network and no credentials — the
 * `SendGridClient` arrangement, reduced to the one verb both vendors use. A
 * status and a body text is genuinely all either adapter reads: FCM's error
 * detail is JSON in the body and APNs's is a `reason` string in the body, and
 * neither needs a header from the response.
 */
export interface PushHttp {
  post(request: PushHttpRequest): Promise<PushHttpResponse>;
}

export interface PushHttpRequest {
  /** Absolute for FCM (plain HTTPS); origin + path for APNs (HTTP/2). */
  readonly origin: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export interface PushHttpResponse {
  readonly status: number;
  readonly body: string;
}
