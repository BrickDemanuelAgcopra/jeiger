/**
 * Brevo — the second entry of the default `notification.email_provider_order`,
 * and therefore the one the failover test proves actually delivers.
 *
 * Unlike SendGrid's, the Brevo SDK is a per-instance client, so the API key is
 * not process state: the client is built on the first send and kept. It is not
 * built at construction, so a deployment without a Brevo key still assembles the
 * provider graph and `isConfigured()` answers false.
 *
 * `maxRetries: 0` is deliberate. The SDK retries on its own by default, and two
 * layers of retry multiply: BullMQ's five attempts times the SDK's two would be
 * ten sends of one message to a provider that is answering 5xx *after* accepting
 * it. Retry policy belongs to `standardJobOptions`, in one place, for every job.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { BrevoClient } from '@getbrevo/brevo';

import { EnvService } from '../../../env/env.service.js';
import { PROVIDER_TIMEOUT_MS } from '../notification.constants.js';
import type { EmailProvider, OutboundEmail, ProviderSendResult } from './provider.types.js';

/** The slice of the Brevo SDK this adapter uses; the tests supply a fake. */
export interface BrevoTransactionalEmails {
  sendTransacEmail(request: {
    sender: { email: string; name?: string };
    to: { email: string }[];
    subject: string;
    htmlContent?: string;
    textContent?: string;
    headers?: Record<string, unknown>;
  }): Promise<{ messageId?: string | undefined }>;
}

export interface BrevoLikeClient {
  readonly transactionalEmails: BrevoTransactionalEmails;
}

@Injectable()
export class BrevoEmailAdapter implements EmailProvider {
  readonly name = 'brevo';
  private readonly logger = new Logger(BrevoEmailAdapter.name);
  private client: BrevoLikeClient | undefined;

  /**
   * @param clientFactory injected by the tests. Defaults to the real SDK; a
   * factory rather than an instance so a deployment with no Brevo key never
   * constructs one. `@Optional()`, so Nest passes `undefined` and the default
   * applies rather than trying to resolve a function type it has no token for.
   */
  constructor(
    private readonly env: EnvService,
    @Optional()
    private readonly clientFactory: (apiKey: string) => BrevoLikeClient = (apiKey) =>
      new BrevoClient({
        apiKey,
        timeoutInSeconds: Math.ceil(PROVIDER_TIMEOUT_MS / 1_000),
        maxRetries: 0,
      }),
  ) {}

  isConfigured(): boolean {
    return this.env.optional('BREVO_API_KEY') !== undefined;
  }

  async send(message: OutboundEmail): Promise<ProviderSendResult> {
    const result = await this.transactional().sendTransacEmail({
      sender: { email: message.fromAddress, name: message.fromName },
      to: [{ email: message.to }],
      subject: message.subject,
      textContent: message.text,
      ...(message.html === undefined ? {} : { htmlContent: message.html }),
      ...(message.headers === undefined ? {} : { headers: { ...message.headers } }),
    });
    return { messageId: result.messageId };
  }

  private transactional(): BrevoTransactionalEmails {
    if (this.client === undefined) {
      const key = this.env.optional('BREVO_API_KEY');
      /* c8 ignore next 3 -- unreachable through the registry, which checks
         isConfigured() first; kept so a direct caller fails clearly. */
      if (key === undefined) {
        throw new Error('BREVO_API_KEY is not set, so the Brevo adapter cannot send.');
      }
      this.client = this.clientFactory(key);
      this.logger.log('Brevo client configured');
    }
    return this.client.transactionalEmails;
  }
}
