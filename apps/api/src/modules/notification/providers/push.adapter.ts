/**
 * Push — the fan-out P09 left as a seam and P34 · TASK-034 completes.
 *
 * The P09 prompt put the adapter here and said why it could not be finished:
 * *"device tokens are registered by `apps/mobile`, which does not exist yet, so
 * every push would have zero recipients"*, and its closing line named the
 * change — *"`isConfigured()` reads `FCM_PROJECT_ID` / `APNS_TEAM_ID`, and
 * `send()` fans out to FCM and APNs. Nothing else in this module moves."* That
 * held: the queue, the processor, the preference check and the log line are the
 * ones P09 wrote.
 *
 * ## A fan-out, not a registry
 *
 * `EmailProviderRegistry` fails over between three adapters because SendGrid,
 * Brevo and SMTP are three interchangeable routes to one address. Push is not
 * like that: **the device decides the vendor.** An APNs token is meaningless to
 * FCM, so "failing over" would be sending an iPhone's token to Google. So this
 * class splits the targets by platform and hands each group to the one
 * transport that can reach it.
 *
 * ## What the job outcome is, given several devices
 *
 * A push goes to every device an account has, and partial success is ordinary —
 * a phone in a drawer with a rotated token alongside one in a pocket. The rules:
 *
 * - **Any delivery succeeded → the job succeeded.** Retrying would re-deliver
 *   to the phones that already got it, and a duplicate notification is worse
 *   than an unreported failure to a dead handset.
 * - **Every device was permanently gone → `PushTargetsUnusableError`**, which
 *   the channel processor turns into an `UnrecoverableError`. Retrying five
 *   times is five more rejections; the rows are now disabled, so the *next*
 *   trigger logs `no_address` instead, which is the honest answer.
 * - **Anything else failed → throw**, which is the retry. A 503 from Apple is
 *   exactly what BullMQ's backoff is for.
 *
 * Dead tokens are pruned before any of that, through `PushTokenDirectory`, so
 * the disable happens even on the path that then throws. Pruning is
 * best-effort by design (`DeviceTokenService.disable` swallows its own failure):
 * a bookkeeping write must not turn a successful delivery into a retry.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { PUSH_TOKEN_DIRECTORY } from '../notification.constants.js';
import type { PushTarget, PushTokenDirectory } from '../notification.types.js';
import { ApnsPushAdapter } from './apns-push.adapter.js';
import { FcmPushAdapter } from './fcm-push.adapter.js';
import {
  NoProviderConfiguredError,
  type OutboundPush,
  type ProviderSendResult,
  type PushProvider,
} from './provider.types.js';
import type { PushContent, PushDelivery, PushTransport } from './push.types.js';

/**
 * Every device this message was addressed to is permanently gone.
 *
 * Distinct from a vendor failure, and the distinction is the retry: no number
 * of attempts revives an uninstalled app. `ChannelProcessor` maps it to
 * `UnrecoverableError`, exactly as it does `NoProviderConfiguredError`.
 */
export class PushTargetsUnusableError extends Error {
  constructor(readonly reasons: readonly string[]) {
    super(
      `Every device token was rejected as permanently invalid: ${reasons.join('; ')}. ` +
        'The rows have been disabled; the next trigger will log no_address.',
    );
    this.name = 'PushTargetsUnusableError';
  }
}

@Injectable()
export class PushAdapter implements PushProvider {
  /**
   * `push` rather than `fcm`.
   *
   * P09's placeholder called itself `fcm` because there was one vendor in
   * prospect. There are two, and `notification_log.provider` has to name the
   * thing that answered — which for a message that went to an iPhone and an
   * Android tablet is the channel, not either vendor. The per-transport
   * attribution is in the log line's `error` field and in the debug log below.
   */
  readonly name = 'push';

  private readonly logger = new Logger(PushAdapter.name);
  private readonly transports: readonly PushTransport[];

  constructor(
    fcm: FcmPushAdapter,
    apns: ApnsPushAdapter,
    @Inject(PUSH_TOKEN_DIRECTORY) private readonly directory: PushTokenDirectory,
  ) {
    this.transports = [fcm, apns];
  }

  /**
   * True when *either* vendor is configured.
   *
   * Not "both": a deployment shipping Android first has FCM credentials and no
   * Apple Developer account, and refusing to send anything until both exist
   * would make the channel useless for the whole of that period. An iOS token
   * on such a deployment is reported per-token rather than as a channel
   * failure — see `transportFor`.
   */
  isConfigured(): boolean {
    return this.transports.some((transport) => transport.isConfigured());
  }

  async send(message: OutboundPush): Promise<ProviderSendResult> {
    if (message.tokens.length === 0) {
      // Unreachable through the pipeline: the dispatcher logs `no_address` for
      // a recipient with no device. Guarded because an empty fan-out that
      // returned "sent" would be a push nobody received, reported as delivered.
      throw new Error('A push reached the adapter with no device tokens.');
    }

    /*
     * Both transports at once. Each one's *own* fan-out over its devices is
     * sequential (see the adapters), so this is two vendor conversations, not
     * sixteen — and an iPhone should not wait on an Android handset's round
     * trip, because the pair of them are what one job's latency is.
     */
    const perTransport = await Promise.all(
      this.transports.map(async (transport) => {
        const targets = message.tokens.filter((target) => target.platform === transport.platform);
        if (targets.length === 0) return [];

        if (!transport.isConfigured()) {
          // A token for a vendor this deployment has no credentials for. Not
          // `unregistered`: the token is fine and the deployment is not, so the
          // row must survive until the credentials arrive.
          return targets.map((target) => ({
            token: target.token,
            ok: false,
            unregistered: false,
            error: `${transport.name} is not configured for this deployment`,
          }));
        }

        return this.sendVia(transport, message, targets);
      }),
    );

    const deliveries = perTransport.flat();
    await this.prune(deliveries);
    return this.outcomeOf(deliveries);
  }

  /**
   * One transport's group, with a thrown vendor error turned into per-token
   * failures.
   *
   * A transport that throws — a credential file that vanished, a token exchange
   * Google refused — must not lose the *other* transport's successes. The
   * failure still reaches the job: `outcomeOf` throws when nothing succeeded.
   */
  private async sendVia(
    transport: PushTransport,
    message: PushContent,
    targets: readonly PushTarget[],
  ): Promise<readonly PushDelivery[]> {
    try {
      return await transport.send(message, targets);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `${transport.name} failed for ${String(targets.length)} device(s): ${reason}`,
      );
      return targets.map((target) => ({
        token: target.token,
        ok: false,
        unregistered: false,
        error: `${transport.name}: ${reason}`,
      }));
    }
  }

  /** Disable every token a vendor said was permanently gone. */
  private async prune(deliveries: readonly PushDelivery[]): Promise<void> {
    // At most `PUSH_FANOUT_LIMIT` rows, each a single indexed UPDATE, and each
    // one swallows its own failure — so they are genuinely independent.
    await Promise.all(
      deliveries
        .filter((delivery) => delivery.unregistered)
        .map(async (delivery) => this.directory.disable(delivery.token, 'unregistered')),
    );
  }

  /** The three rules in the header, in order. */
  private outcomeOf(deliveries: readonly PushDelivery[]): ProviderSendResult {
    const succeeded = deliveries.filter((delivery) => delivery.ok);
    if (succeeded.length > 0) {
      if (succeeded.length < deliveries.length) {
        this.logger.debug(
          `push delivered to ${String(succeeded.length)} of ${String(deliveries.length)} device(s)`,
        );
      }
      const messageId = succeeded.find((delivery) => delivery.messageId !== undefined)?.messageId;
      return messageId === undefined ? {} : { messageId };
    }

    const reasons = deliveries.map((delivery) => delivery.error ?? 'unknown');

    if (deliveries.every((delivery) => delivery.unregistered)) {
      throw new PushTargetsUnusableError(reasons);
    }

    // Everything else retries. `NoProviderConfiguredError` when *no* transport
    // was configured for any of the targets, so the job dead-letters with the
    // operator's actual problem rather than five attempts at a channel that
    // cannot send.
    if (deliveries.length > 0 && this.transports.every((transport) => !transport.isConfigured())) {
      throw new NoProviderConfiguredError('push');
    }

    throw new Error(`Every push delivery failed: ${reasons.join('; ')}`);
  }
}
