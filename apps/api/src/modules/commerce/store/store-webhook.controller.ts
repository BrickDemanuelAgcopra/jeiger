/**
 * `POST /webhooks/apple` and `POST /webhooks/google` — App Store Server
 * Notifications v2 and Google Play Real-time Developer Notifications (P78 ·
 * `PAY-1` mobile; ADR-086 §3). The Stripe controller's shape, point for point:
 *
 * - **`@Public()`** — neither store holds a JEIGER token. Apple's
 *   `signedPayload` is verified against Apple's roots (`AppleSignedData`);
 *   Play's push is authenticated by the OIDC token Pub/Sub attaches
 *   (`GooglePushVerifier`).
 * - **Claimed before dispatched** — `webhook_events (provider, event_id)` is
 *   unique (Apple's `notificationUUID`, Pub/Sub's `messageId`), so a redelivery
 *   is recorded `duplicate` and changes nothing.
 * - **200 once verified**, whatever the handler did: a `failed` row is how an
 *   operator finds a handler error, and store billing is state-based — the next
 *   notification, the phone's next verify or a restore re-derives the state a
 *   failed delivery missed.
 * - **No `@Requires()`**, no idempotency key, the default throttle bucket —
 *   for the Stripe controller's reasons.
 *
 * A bad signature is 400 (Apple) or 401 (Pub/Sub); a deployment without the
 * store's settings answers 503 and verifies nothing.
 */

import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Inject,
  Logger,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import { NotificationTypeV2 } from '@apple/app-store-server-library';

import { Public } from '../../../common/decorators/public.decorator.js';
import { CommerceMetrics } from '../webhooks/commerce-metrics.js';
import { WebhookLogStore } from '../webhooks/webhook-log.store.js';
import {
  AppleSignatureError,
  APPLE_SIGNED_DATA,
  type AppleSignedData,
} from './apple-signed-data.js';
import {
  GOOGLE_PUSH_VERIFIER,
  GooglePushRefusedError,
  type GooglePushVerifier,
} from './google-push-verifier.js';
import {
  StoreBillingService,
  StoreRejectedError,
  type NotificationOutcome,
} from './store-billing.service.js';

/** The bounded `event_type` label: Apple's closed enum, Play's four kinds. */
const APPLE_TYPES = new Set<string>(Object.values(NotificationTypeV2));

@Controller({ path: 'webhooks', version: '1' })
export class StoreWebhookController {
  private readonly logger = new Logger(StoreWebhookController.name);

  constructor(
    private readonly store: StoreBillingService,
    private readonly log: WebhookLogStore,
    private readonly metrics: CommerceMetrics,
    @Inject(APPLE_SIGNED_DATA) private readonly apple: AppleSignedData | null,
    @Inject(GOOGLE_PUSH_VERIFIER) private readonly google: GooglePushVerifier,
  ) {}

  @Post('apple')
  @Public()
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async appleNotification(@Body() body: unknown): Promise<{ received: true; status: string }> {
    if (this.apple === null) {
      throw new ServiceUnavailableException(
        'This deployment cannot accept App Store notifications.',
      );
    }
    const signedPayload = (body as { signedPayload?: unknown } | null)?.signedPayload;
    if (typeof signedPayload !== 'string' || signedPayload.length > 65_536) {
      throw new BadRequestException('Missing signedPayload.');
    }

    let decoded;
    try {
      decoded = await this.apple.notification(signedPayload);
    } catch (error) {
      this.logger.warn(
        `rejected an App Store notification: ${error instanceof AppleSignatureError ? error.code : String(error)}`,
      );
      throw new BadRequestException('Signature verification failed.');
    }
    const { payload } = decoded;
    const type = payload.notificationType ?? 'UNKNOWN';
    const eventId = payload.notificationUUID;
    if (eventId === undefined) throw new BadRequestException('Missing notificationUUID.');

    const status = await this.settle(
      'apple',
      eventId,
      payload.subtype === undefined ? type : `${type}.${payload.subtype}`,
      APPLE_TYPES.has(type) ? type : 'other',
      payload as unknown as Record<string, unknown>,
      () =>
        this.store.appleNotification({
          ...(payload.notificationType === undefined
            ? {}
            : { notificationType: payload.notificationType }),
          ...(payload.signedDate === undefined ? {} : { signedDate: payload.signedDate }),
          ...(payload.data === undefined
            ? {}
            : {
                data: {
                  ...(payload.data.signedTransactionInfo === undefined
                    ? {}
                    : { signedTransactionInfo: payload.data.signedTransactionInfo }),
                  ...(payload.data.signedRenewalInfo === undefined
                    ? {}
                    : { signedRenewalInfo: payload.data.signedRenewalInfo }),
                  ...(typeof payload.data.status === 'number'
                    ? { status: payload.data.status }
                    : {}),
                },
              }),
        }),
    );
    return { received: true, status };
  }

  @Post('google')
  @Public()
  @HttpCode(200)
  @ApiExcludeEndpoint()
  async googleNotification(
    @Headers('authorization') authorization: string | undefined,
    @Body() body: unknown,
  ): Promise<{ received: true; status: string }> {
    try {
      await this.google.verify(authorization);
    } catch (error) {
      if (error instanceof GooglePushRefusedError && error.code === 'unconfigured') {
        throw new ServiceUnavailableException(error.message);
      }
      this.logger.warn('rejected a Play notification push: the token did not verify');
      throw new UnauthorizedException('Push authentication failed.');
    }

    const message = (body as { message?: { data?: unknown; messageId?: unknown } } | null)?.message;
    if (typeof message?.messageId !== 'string' || typeof message.data !== 'string') {
      throw new BadRequestException('Not a Pub/Sub push message.');
    }
    let notification: Record<string, unknown>;
    try {
      notification = JSON.parse(Buffer.from(message.data, 'base64').toString('utf8')) as Record<
        string,
        unknown
      >;
    } catch {
      throw new BadRequestException('The message data is not a Play notification.');
    }
    const kind = googleKind(notification);

    const status = await this.settle('google', message.messageId, kind, kind, notification, () =>
      this.store.googleNotification(
        notification as Parameters<StoreBillingService['googleNotification']>[0],
      ),
    );
    return { received: true, status };
  }

  /** Claim, dispatch, settle, count — the `WebhookDispatcherService` order. */
  private async settle(
    provider: 'apple' | 'google',
    eventId: string,
    type: string,
    label: string,
    payload: Record<string, unknown>,
    handle: () => Promise<NotificationOutcome>,
  ): Promise<string> {
    const claim = await this.log.claim({ provider, eventId, type, payload });
    let status: 'processed' | 'ignored' | 'duplicate' | 'failed';
    if (!claim.won) {
      status = 'duplicate';
    } else {
      try {
        status = await handle();
        await this.log.settle(claim.id, status);
      } catch (error) {
        const message =
          error instanceof StoreRejectedError
            ? `${error.code}: ${error.message}`
            : error instanceof Error
              ? error.message
              : String(error);
        this.logger.error(`${provider} notification ${eventId} (${type}) failed: ${message}`);
        await this.log.settle(claim.id, 'failed', message.slice(0, 2_000));
        status = 'failed';
      }
    }
    this.metrics.recordStoreWebhook(provider, label, status);
    return status;
  }
}

function googleKind(notification: Record<string, unknown>): string {
  if (notification['subscriptionNotification'] !== undefined) return 'subscription';
  if (notification['oneTimeProductNotification'] !== undefined) return 'one_time_product';
  if (notification['voidedPurchaseNotification'] !== undefined) return 'voided_purchase';
  if (notification['testNotification'] !== undefined) return 'test';
  return 'other';
}
