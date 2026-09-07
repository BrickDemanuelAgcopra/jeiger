/**
 * SendGrid — the first entry of the default `notification.email_provider_order`.
 *
 * `@sendgrid/mail` exposes a module-level singleton whose API key is process
 * state. That is tolerable here, and only here, because there is exactly one
 * SendGrid account per deployment: the key is set once, on the first send, from
 * `EnvService`. It is *not* set at construction, so a deployment without a
 * SendGrid key can still build the provider graph — which is what makes
 * `isConfigured()` a normal answer rather than a boot failure.
 *
 * The SDK's own error carries the vendor's explanation in `response.body`, which
 * is where SendGrid puts "this address is on your bounce list" and "the from
 * domain is not verified". Flattening it into the thrown message is what makes a
 * dead-letter entry actionable instead of "Bad Request".
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import sgMail from '@sendgrid/mail';

import { EnvService } from '../../../env/env.service.js';
import { PROVIDER_TIMEOUT_MS } from '../notification.constants.js';
import type { EmailProvider, OutboundEmail, ProviderSendResult } from './provider.types.js';

/** `MailDataRequired` is not importable through the SDK's `export =`. */
type SendGridMail = Parameters<typeof sgMail.send>[0];

/** The client surface this adapter uses; injected as a fake by the tests. */
export interface SendGridClient {
  setApiKey(apiKey: string): void;
  setTimeout(timeout: number): void;
  send(data: SendGridMail): Promise<[{ statusCode: number; headers: unknown }, unknown]>;
}

/**
 * Pull the vendor's explanation out of whatever the SDK threw.
 *
 * Exported because it is the part worth testing: the shape is
 * `error.response.body.errors[].message`, and it is easy to get wrong in a way
 * that is invisible until the day someone needs it.
 */
export function describeSendGridError(error: unknown): string {
  const base = error instanceof Error ? error.message : String(error);
  const response = (error as { response?: { body?: unknown } } | null)?.response;
  const body = response?.body as { errors?: { message?: unknown }[] } | undefined;
  const details = (body?.errors ?? [])
    .map((issue) => (typeof issue.message === 'string' ? issue.message : undefined))
    .filter((message): message is string => message !== undefined);
  return details.length === 0 ? base : `${base}: ${details.join('; ')}`;
}

@Injectable()
export class SendGridEmailAdapter implements EmailProvider {
  readonly name = 'sendgrid';
  private readonly logger = new Logger(SendGridEmailAdapter.name);
  private configured = false;

  /**
   * @param client injected by the tests. `@Optional()`, so Nest passes
   * `undefined` and the default — the SDK's module-level singleton — applies;
   * without it the container would try to resolve `SendGridClient`, which is an
   * interface and has no token.
   */
  constructor(
    private readonly env: EnvService,
    @Optional() private readonly client: SendGridClient = sgMail,
  ) {}

  isConfigured(): boolean {
    return this.env.optional('SENDGRID_API_KEY') !== undefined;
  }

  async send(message: OutboundEmail): Promise<ProviderSendResult> {
    this.ensureApiKey();

    try {
      const [response] = await this.client.send({
        to: message.to,
        from: { email: message.fromAddress, name: message.fromName },
        subject: message.subject,
        text: message.text,
        ...(message.html === undefined ? {} : { html: message.html }),
        ...(message.headers === undefined ? {} : { headers: { ...message.headers } }),
      } as SendGridMail);

      // SendGrid answers 202 and puts its id in a header rather than a body.
      const headers = response.headers as Record<string, unknown> | undefined;
      const id = headers?.['x-message-id'];
      return { messageId: typeof id === 'string' ? id : undefined };
    } catch (error) {
      throw new Error(describeSendGridError(error), { cause: error });
    }
  }

  private ensureApiKey(): void {
    if (this.configured) return;
    const key = this.env.optional('SENDGRID_API_KEY');
    /* c8 ignore next 3 -- unreachable through the registry, which checks
       isConfigured() first; kept so a direct caller fails clearly. */
    if (key === undefined) {
      throw new Error('SENDGRID_API_KEY is not set, so the SendGrid adapter cannot send.');
    }
    this.client.setApiKey(key);
    this.client.setTimeout(PROVIDER_TIMEOUT_MS);
    this.configured = true;
    this.logger.log('SendGrid client configured');
  }
}
