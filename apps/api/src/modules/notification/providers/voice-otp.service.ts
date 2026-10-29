/**
 * The spoken one-time code (`AUTH-2`, "voice fallback") — the notification
 * module's second exported port, and the only one that is synchronous.
 *
 * **Why this is not a fifth channel.** `NOTIFICATION_CHANNELS` has four, and
 * adding `voice` would mean a queue, a processor, a preference row, an admin
 * template row per locale and a `notification_preferences` toggle — for a path
 * that is one user pressing "call me instead" after an SMS did not arrive.
 * Voice is not a channel anyone has a *preference* about; it is a retry of the
 * SMS by another route, chosen deliberately, in the moment. So it reuses the
 * `account.otp` SMS template — the same copy, the same locale ladder, the same
 * administrator edit — and places one call.
 *
 * **Why it is synchronous, when `trigger()` is not.** `NotificationsService`
 * enqueues because its caller is inside a request or a transaction and must not
 * wait on a provider. Here the caller *is* the user, waiting, and the answer
 * they need is "your phone is about to ring" or "we cannot call you, ask for
 * another text". A queued call would answer neither.
 *
 * **It still writes to `notification_log`.** ADR-016's rule is that every
 * outcome — including every refusal — is answerable from the log, and a voice
 * OTP that never arrived is exactly the question support gets. The row is
 * written on channel `sms` with provider `telnyx-voice` (`twilio-voice` until
 * TASK-111, ADR-175): the channel column is a
 * closed set that a Cassandra table and four processors share, and the provider
 * column is the field that already distinguishes `smtp` from `sendgrid`.
 */

import { Injectable, Logger } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import { addressHash } from '../address.js';
import { NotificationLogService, newNotificationId } from '../notification-log.service.js';
import { renderBody } from '../pipeline/renderer.js';
import { TemplateStore } from '../template-store.service.js';
import { SmsProviderRegistry } from './sms-provider.registry.js';

/** What the caller must supply; the copy comes from the template. */
export interface VoiceOtpRequest {
  /** E.164. */
  readonly to: string;
  readonly code: string;
  readonly expiresInMinutes: number;
  readonly locale?: string | undefined;
  readonly userId?: string | undefined;
  readonly displayName?: string | undefined;
}

/** Why a call was not placed. Each maps to something the client can offer. */
export type VoiceOtpFailure = 'no_caller_id' | 'no_template' | 'provider_failed';

export type VoiceOtpResult =
  | { readonly placed: true; readonly provider: string }
  | { readonly placed: false; readonly reason: VoiceOtpFailure };

/** `account.otp` — the same key the SMS uses. */
const TEMPLATE_KEY = 'account.otp';
const PROVIDER_LABEL = 'telnyx-voice';

/**
 * Space the digits so text-to-speech reads them out one at a time.
 *
 * `<Say>` pronounces `123456` as "one hundred twenty-three thousand four hundred
 * fifty-six", which is not a code anyone can write down. Spacing is done here
 * rather than in the Telnyx adapter because only the caller knows which of the
 * rendered values is a code — `otpTexml`'s own comment says so.
 */
export function spellOut(code: string): string {
  return code.split('').join(' ');
}

@Injectable()
export class VoiceOtpService {
  private readonly logger = new Logger(VoiceOtpService.name);

  constructor(
    private readonly templates: TemplateStore,
    private readonly sms: SmsProviderRegistry,
    private readonly log: NotificationLogService,
    private readonly config: ConfigStore,
  ) {}

  /** True when a call can actually be placed — the client renders the button on it. */
  available(): boolean {
    return this.sms.canCall();
  }

  async call(request: VoiceOtpRequest): Promise<VoiceOtpResult> {
    const notificationId = newNotificationId();
    const recipientKeyValue = request.userId ?? `addr:${addressHash('sms', request.to)}`;

    if (!this.available()) {
      await this.record(notificationId, recipientKeyValue, 'failed', {
        error: 'no voice caller id is configured',
        address: request.to,
      });
      return { placed: false, reason: 'no_caller_id' };
    }

    const template = await this.templates.resolve(TEMPLATE_KEY, 'sms', request.locale);
    if (template === undefined) {
      // The SMS row is disabled or empty. Refusing rather than speaking a
      // hard-coded sentence: the copy is the administrator's, and a fallback
      // string here would be a second, unreviewed version of it.
      await this.record(notificationId, recipientKeyValue, 'no_template', {
        address: request.to,
      });
      return { placed: false, reason: 'no_template' };
    }

    const rendered = await renderBody(
      `${TEMPLATE_KEY}:sms:${template.locale}:v${template.version}:voice`,
      template.body,
      {
        siteName: 'JEIGER',
        displayName: request.displayName ?? '',
        code: spellOut(request.code),
        expiresInMinutes: request.expiresInMinutes,
      },
      'sms',
    );

    try {
      const ringSeconds = await this.config.get('notification.voice_otp_ring_seconds');
      const outcome = await this.sms.call({ to: request.to, message: rendered.body, ringSeconds });
      if (outcome === undefined) {
        // `canCall()` said yes and the registry then said no: the caller id was
        // removed between the two. Reported as the same refusal, so the client
        // offers a resend rather than an error.
        await this.record(notificationId, recipientKeyValue, 'failed', {
          error: 'the voice caller id disappeared between the check and the call',
          address: request.to,
        });
        return { placed: false, reason: 'no_caller_id' };
      }

      await this.record(notificationId, recipientKeyValue, 'sent', {
        providerMessageId: outcome.messageId,
        address: request.to,
      });
      return { placed: true, provider: PROVIDER_LABEL };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'unknown error';
      this.logger.error(`voice OTP call failed: ${message}`);
      await this.record(notificationId, recipientKeyValue, 'failed', {
        error: message,
        address: request.to,
      });
      return { placed: false, reason: 'provider_failed' };
    }
  }

  private async record(
    notificationId: string,
    recipientKeyValue: string,
    outcome: 'sent' | 'failed' | 'no_template',
    detail: {
      readonly providerMessageId?: string | undefined;
      readonly error?: string | undefined;
      readonly address: string;
    },
  ): Promise<void> {
    await this.log.record({
      notificationId,
      recipientKey: recipientKeyValue,
      templateKey: TEMPLATE_KEY,
      category: 'account',
      channel: 'sms',
      locale: 'en',
      outcome,
      provider: PROVIDER_LABEL,
      attempt: 1,
      ...detail,
    });
  }
}
