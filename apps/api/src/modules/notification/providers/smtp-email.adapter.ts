/**
 * SMTP — Mailpit locally (the P09 prompt: "Local: SMTP → Mailpit"), and Amazon
 * SES's SMTP interface in staging and production (TASK-112, PRD §12 q1222).
 *
 * `SMTP_URL` is parsed into an options object rather than handed to
 * `createTransport` as a string, because the string overload takes no connection
 * options and the defaults nodemailer ships are wrong for a queue worker: two
 * minutes to connect, thirty seconds for the greeting, ten minutes of socket
 * inactivity. A relay that accepts the TCP connection and then stops talking
 * would hold a BullMQ concurrency slot for ten minutes; the job's own retry is
 * the right answer and it cannot happen until the socket gives up.
 *
 * Pooled, and the transport is kept: a burst of a hundred reminders becomes a
 * hundred messages over a few connections rather than a hundred TCP handshakes.
 *
 * Configured means `SMTP_URL` is set. It is optional in the schema because a
 * deployable that sends no email (api-core, api-worker) has no relay, and an
 * environment whose relay is not sealed yet still boots: `isConfigured()`
 * returning false is how the registry skips this adapter without treating a
 * missing URL as an outage. In staging and production the URL is
 * `smtps://…@email-smtp.<region>.amazonaws.com:465`, sealed by
 * `seal-app-secrets.sh <env> --smtp-url`, which percent-encodes the SES
 * password's `/`, `+` and `=` for the decoding below.
 */

import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { createTransport } from 'nodemailer';
import type { SMTPPoolOptions, SMTPPoolSentMessageInfo, Transporter } from 'nodemailer';

import { EnvService } from '../../../env/env.service.js';
import { PROVIDER_TIMEOUT_MS } from '../notification.constants.js';
import type { EmailProvider, OutboundEmail, ProviderSendResult } from './provider.types.js';

/** Thrown when `SMTP_URL` is set but is not a URL this adapter can dial. */
export class InvalidSmtpUrlError extends Error {
  constructor(reason: string) {
    super(`SMTP_URL is not usable: ${reason}`);
    this.name = 'InvalidSmtpUrlError';
  }
}

/**
 * Turn `smtp://user:pass@host:port` into transport options.
 *
 * Exported so the parsing is testable without a socket. `smtps:` implies TLS
 * from the first byte and port 465; `smtp:` uses STARTTLS opportunistically on
 * 587, which is what a relay expects and what Mailpit tolerates.
 */
export function parseSmtpUrl(rawUrl: string): SMTPPoolOptions & { pool: true } {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new InvalidSmtpUrlError('it is not a valid URL');
  }
  if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:') {
    throw new InvalidSmtpUrlError(`unsupported scheme "${url.protocol}"; expected smtp or smtps`);
  }
  if (url.hostname === '') throw new InvalidSmtpUrlError('it names no host');

  const secure = url.protocol === 'smtps:';
  const username = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);

  return {
    pool: true,
    host: url.hostname,
    port: url.port === '' ? (secure ? 465 : 587) : Number(url.port),
    secure,
    // Credentials only when the URL carries them: Mailpit accepts anonymous
    // submission, and sending an empty AUTH makes it reject the session.
    ...(username === '' ? {} : { auth: { user: username, pass: password } }),
    connectionTimeout: PROVIDER_TIMEOUT_MS,
    greetingTimeout: PROVIDER_TIMEOUT_MS,
    socketTimeout: PROVIDER_TIMEOUT_MS,
    // A template body is administrator input. Nodemailer will happily read a
    // file path or fetch a URL if one appears in a message; nothing here passes
    // attachments, and forcing both off means nothing ever can.
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}

@Injectable()
export class SmtpEmailAdapter implements EmailProvider, OnApplicationShutdown {
  readonly name = 'smtp';
  private readonly logger = new Logger(SmtpEmailAdapter.name);
  private transport: Transporter<SMTPPoolSentMessageInfo> | undefined;

  constructor(private readonly env: EnvService) {}

  isConfigured(): boolean {
    return this.env.optional('SMTP_URL') !== undefined;
  }

  async send(message: OutboundEmail): Promise<ProviderSendResult> {
    const info = await this.transporter().sendMail({
      from: { address: message.fromAddress, name: message.fromName },
      to: message.to,
      subject: message.subject,
      text: message.text,
      ...(message.html === undefined ? {} : { html: message.html }),
      ...(message.headers === undefined ? {} : { headers: { ...message.headers } }),
    });
    return { messageId: info.messageId };
  }

  onApplicationShutdown(): void {
    this.transport?.close();
    this.transport = undefined;
  }

  private transporter(): Transporter<SMTPPoolSentMessageInfo> {
    if (this.transport !== undefined) return this.transport;

    const url = this.env.optional('SMTP_URL');
    /* c8 ignore next 3 -- unreachable through the registry, which checks
       isConfigured() first; kept so a direct caller fails clearly. */
    if (url === undefined) {
      throw new InvalidSmtpUrlError('it is not set');
    }

    this.transport = createTransport(parseSmtpUrl(url));
    this.logger.log('SMTP transport ready');
    return this.transport;
  }
}
