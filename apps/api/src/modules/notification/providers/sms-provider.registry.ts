/**
 * Which SMS adapter sends, and the voice fallback behind it.
 *
 * Simpler than the email registry, because the choice is not a preference: there
 * is one vendor (Telnyx since TASK-111, ADR-175) and one local sink (the
 * console), and they are never both right. **Production always uses Telnyx**,
 * or reports SMS unavailable when its keys are not deployed; everywhere else
 * prefers the
 * console sink, so a developer reads an OTP out of the log rather than paying
 * for a message — and, more importantly, so a test run cannot text a real
 * person. `ConsoleSmsAdapter.isConfigured()` is what enforces the production
 * half, which means the rule lives in one place rather than in an `if` here as
 * well.
 *
 * There is no failover chain. A second SMS vendor would be a second sender
 * identity, a second set of opt-out records and a second compliance
 * registration; PDD §12 names one, and inventing a fallback would be inventing a
 * vendor relationship.
 */

import { Injectable, Logger } from '@nestjs/common';

import { NotificationMetrics } from '../notification-metrics.js';
import { ConsoleSmsAdapter } from './console-sms.adapter.js';
import { TelnyxAdapter } from './telnyx-sms.adapter.js';
import {
  NoProviderConfiguredError,
  type OutboundSms,
  type OutboundVoice,
  type SmsProvider,
} from './provider.types.js';

export interface SmsSendOutcome {
  readonly provider: string;
  readonly messageId?: string | undefined;
}

@Injectable()
export class SmsProviderRegistry {
  private readonly logger = new Logger(SmsProviderRegistry.name);

  constructor(
    private readonly telnyx: TelnyxAdapter,
    private readonly console: ConsoleSmsAdapter,
    private readonly metrics: NotificationMetrics,
  ) {}

  /**
   * The adapter that will be used: the console outside production, Telnyx in
   * it, and `undefined` — SMS unavailable — when production has no Telnyx keys.
   */
  active(): SmsProvider | undefined {
    if (this.console.isConfigured()) return this.console;
    if (this.telnyx.isConfigured()) return this.telnyx;
    return undefined;
  }

  async send(message: OutboundSms): Promise<SmsSendOutcome> {
    const provider = this.active();
    if (provider === undefined) throw new NoProviderConfiguredError('sms');

    const startedAt = Date.now();
    try {
      const result = await provider.send(message);
      this.metrics.recordProviderDuration(Date.now() - startedAt, {
        channel: 'sms',
        provider: provider.name,
        outcome: 'sent',
      });
      return { provider: provider.name, messageId: result.messageId };
    } catch (error) {
      this.metrics.recordProviderDuration(Date.now() - startedAt, {
        channel: 'sms',
        provider: provider.name,
        outcome: 'failed',
      });
      throw error;
    }
  }

  /**
   * Whether a voice call can be placed at all.
   *
   * Asked *before* offering the button, so a deployment without
   * `TELNYX_VOICE_CONNECTION_ID`, `TELNYX_VOICE_FROM_NUMBER` and `TELNYX_ACCOUNT_SID` renders "resend the text" rather than a control
   * that fails when pressed. `call()` re-checks, because the two questions are
   * separated by however long a user takes to read the screen.
   */
  canCall(): boolean {
    return this.telnyx.canCall();
  }

  /**
   * The voice OTP fallback (`AUTH-1`, `AUTH-2`).
   *
   * Not on the delivery path: `VoiceOtpService` calls it when an SMS OTP was
   * not received, so it is a deliberate second attempt by a user pressing a
   * button, never an automatic escalation. Returns `undefined` when no caller id
   * is configured, so the caller can offer "resend" instead of failing.
   */
  async call(message: OutboundVoice): Promise<SmsSendOutcome | undefined> {
    if (!this.canCall()) {
      this.logger.warn(
        'voice OTP requested but the Telnyx voice connection or caller id is not set',
      );
      return undefined;
    }
    const result = await this.telnyx.call(message);
    return { provider: this.telnyx.name, messageId: result.messageId };
  }
}
