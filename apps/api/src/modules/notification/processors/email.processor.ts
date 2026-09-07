/**
 * The `notification-email` queue.
 *
 * Everything shared with the other three channels is in `ChannelProcessor`; what
 * is here is the shape of an email:
 *
 *  - **A plain-text alternative always.** A `text/html`-only message scores
 *    worse with every spam filter and gives a screen reader nothing. The body is
 *    HTML when it came through MJML, so the text part is derived from it;
 *    otherwise the body *is* the text.
 *  - **`List-Unsubscribe` and `List-Unsubscribe-Post`** (RFC 8058) on every
 *    message that carries an unsubscribe link. Gmail and Yahoo require the pair
 *    on bulk mail, and — more usefully — a recipient who uses the client's own
 *    unsubscribe button lands on our endpoint rather than on the spam button.
 *  - **The from-identity** is the template's `sender` when it set one, and the
 *    deployment's `EMAIL_FROM_ADDRESS` otherwise.
 */

import { Processor } from '@nestjs/bullmq';

import { EnvService } from '../../../env/env.service.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { NotificationLogService } from '../notification-log.service.js';
import { NotificationMetrics } from '../notification-metrics.js';
import type { ChannelJob, DeliveryResult } from '../notification.types.js';
import { htmlToPlainText, looksLikeMjml } from '../pipeline/renderer.js';
import { ThrottleGate } from '../pipeline/throttle.js';
import { EmailProviderRegistry } from '../providers/email-provider.registry.js';
import { TemplateStore } from '../template-store.service.js';
import { ChannelProcessor } from './channel.processor.js';

/**
 * Whether the rendered body is HTML.
 *
 * The renderer only produces HTML by compiling MJML, and an MJML document always
 * comes back as a full `<html>` document — so "starts with a doctype or an html
 * tag" is the honest test, and a body that is neither is plain text a template
 * author wrote as plain text.
 */
export function isHtmlBody(body: string): boolean {
  return /^\s*(<!doctype html|<html[\s>])/iu.test(body);
}

@Processor('notification-email')
export class EmailProcessor extends ChannelProcessor {
  protected readonly channel = 'email' as const;

  constructor(
    queues: QueueService,
    templates: TemplateStore,
    throttle: ThrottleGate,
    log: NotificationLogService,
    metrics: NotificationMetrics,
    private readonly providers: EmailProviderRegistry,
    private readonly env: EnvService,
  ) {
    super({ queues, templates, throttle, log, metrics });
  }

  protected async deliver(job: ChannelJob): Promise<DeliveryResult> {
    const to = job.recipient.email;
    /* c8 ignore next 3 -- unreachable: the dispatcher logs `no_address` and
       never enqueues a job whose recipient has no email. */
    if (to === undefined) {
      throw new Error('An email job reached the processor with no recipient address.');
    }

    const html = isHtmlBody(job.body) || looksLikeMjml(job.body) ? job.body : undefined;
    const text = html === undefined ? job.body : htmlToPlainText(html);

    const unsubscribe = unsubscribeHeaders(job);
    const result = await this.providers.send({
      to,
      subject: job.subject,
      text,
      ...(html === undefined ? {} : { html }),
      fromAddress: job.sender ?? this.env.get('EMAIL_FROM_ADDRESS'),
      fromName: this.env.get('EMAIL_FROM_NAME'),
      ...(unsubscribe === undefined ? {} : { headers: unsubscribe }),
    });

    return {
      outcome: 'sent',
      provider: result.provider,
      ...(result.messageId === undefined ? {} : { providerMessageId: result.messageId }),
    };
  }
}

/**
 * The RFC 8058 header pair, or `undefined` for a transactional message.
 *
 * The URL is recovered from the rendered body rather than carried on the job:
 * the dispatcher already put it there for the template to use, and duplicating it
 * on the job would create a second copy that could disagree with the one the
 * recipient can see. A transactional template renders no such link, so there is
 * nothing to find and no header — which is correct, because a verification email
 * is not something to unsubscribe from.
 */
export function unsubscribeHeaders(
  job: Pick<ChannelJob, 'body'>,
): Record<string, string> | undefined {
  const match = /https?:\/\/[^\s"'<>)]*\/notifications\/unsubscribe\?token=[^\s"'<>)]+/u.exec(
    job.body,
  );
  if (match === null) return undefined;

  const url = match[0].replace(/&amp;/gu, '&');
  return {
    'List-Unsubscribe': `<${url}>`,
    // The half that makes the mail client's own button a POST to our endpoint
    // rather than a GET a link-scanner can trigger by accident.
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}
