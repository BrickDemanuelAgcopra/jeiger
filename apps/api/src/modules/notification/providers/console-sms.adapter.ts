/**
 * The local SMS sink — the P09 prompt's "SMS → console adapter".
 *
 * Email has Mailpit; SMS has no equivalent that is worth running, so a developer
 * reading an OTP out of the API log is the local flow. That is only acceptable
 * because of the guard below.
 *
 * **It refuses to run in production.** An SMS body carries one-time codes, and a
 * one-time code in a log line is a one-time code in the log aggregator, the
 * backup and everyone who can read either (CLAUDE.md, Security: PII
 * log-redacted). So the adapter reports itself unconfigured whenever
 * `NODE_ENV=production`, and the registry picks Telnyx instead (or reports SMS
 * unavailable, ADR-175). If it is ever
 * reached in production anyway it throws rather than logging.
 *
 * The number is masked even in development: enough to tell two test devices
 * apart, not enough to be a phone number in a shared terminal.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EnvService } from '../../../env/env.service.js';
import type { OutboundSms, ProviderSendResult, SmsProvider } from './provider.types.js';

/** `+14155550123` → `+1415…0123`. Keeps the country and the last four. */
export function maskPhone(phone: string): string {
  if (phone.length <= 8) return '***';
  return `${phone.slice(0, 4)}…${phone.slice(-4)}`;
}

@Injectable()
export class ConsoleSmsAdapter implements SmsProvider {
  readonly name = 'console';
  private readonly logger = new Logger(ConsoleSmsAdapter.name);
  private counter = 0;

  constructor(private readonly env: EnvService) {}

  isConfigured(): boolean {
    return !this.env.isProduction;
  }

  send(message: OutboundSms): Promise<ProviderSendResult> {
    if (this.env.isProduction) {
      throw new Error(
        'The console SMS adapter must never run in production: it would write one-time codes to the log.',
      );
    }

    this.counter += 1;
    this.logger.log(`[local SMS] to=${maskPhone(message.to)} body=${JSON.stringify(message.body)}`);
    return Promise.resolve({ messageId: `console-${this.counter}` });
  }
}
