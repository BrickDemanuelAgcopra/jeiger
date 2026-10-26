/**
 * SES bounces and complaints, as Amazon SNS delivers them (TASK-174 ·
 * `NOT-3`; PRD §12 q1279; TASK-112 scope 3).
 *
 * In order, and each step refuses before the next is tried:
 *
 * 1. the body is an SNS message (`SnsMessageSchema`);
 * 2. its `TopicArn` is one of `notification.ses_event_topic_arns` — an empty
 *    list refuses everything, so a deployment that never subscribed accepts
 *    nothing;
 * 3. its `SigningCertURL` is an HTTPS `.pem` on `sns.<region>.amazonaws.com`,
 *    and the certificate fetched from there is issued for that host and signed
 *    this message (`signatureVerifies`);
 * 4. its `MessageId` has not been handled — a Redis `SET NX` for fourteen days
 *    (SNS retries for at most a few hours; a suppression is an upsert anyway,
 *    so a second handling would change nothing but is not done).
 *
 * Then: a `SubscriptionConfirmation` is confirmed by fetching its
 * `SubscribeURL` under the same host rule; a permanent bounce suppresses each
 * bounced address (`bounce`); a complaint suppresses each complainant
 * (`complaint`); anything else — a transient bounce, a delivery — is counted
 * and dropped. Addresses are never logged.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { SuppressionService } from '../suppression.service.js';
import {
  sesOutcome,
  signatureVerifies,
  signingCertHost,
  snsHostOf,
  SnsMessageSchema,
  type SnsMessage,
} from './sns-message.js';
import { SNS_HTTP, type SnsHttp } from './sns-http.js';

const SEEN_PREFIX = 'ses-events:seen';
const SEEN_SECONDS = 14 * 86_400;

export type SesEventResult =
  | { readonly kind: 'rejected'; readonly why: SesRejection }
  | { readonly kind: 'duplicate' }
  | { readonly kind: 'confirmed' }
  | { readonly kind: 'suppressed'; readonly reason: 'bounce' | 'complaint'; readonly count: number }
  | { readonly kind: 'ignored'; readonly why: string };

export type SesRejection =
  | 'not_sns'
  | 'unexpected_topic'
  | 'bad_certificate_url'
  | 'certificate_unavailable'
  | 'bad_signature'
  | 'bad_subscribe_url';

@Injectable()
export class SesEventsService {
  private readonly logger = new Logger(SesEventsService.name);

  constructor(
    private readonly config: ConfigStore,
    private readonly suppression: SuppressionService,
    @Inject(SNS_HTTP) private readonly http: SnsHttp,
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
  ) {}

  async handle(body: string, now: Date = new Date()): Promise<SesEventResult> {
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      return { kind: 'rejected', why: 'not_sns' };
    }
    const parsed = SnsMessageSchema.safeParse(raw);
    if (!parsed.success) return { kind: 'rejected', why: 'not_sns' };
    const message = parsed.data;

    const topics = await this.config.get('notification.ses_event_topic_arns');
    if (!topics.includes(message.TopicArn)) return { kind: 'rejected', why: 'unexpected_topic' };

    const verified = await this.verify(message, now);
    if (verified !== null) return { kind: 'rejected', why: verified };

    const first = await this.redis.set(
      `${SEEN_PREFIX}:${message.MessageId}`,
      '1',
      'EX',
      SEEN_SECONDS,
      'NX',
    );
    if (first === null) return { kind: 'duplicate' };

    try {
      return await this.act(message);
    } catch (error) {
      // Let SNS retry: the message was not acted on.
      await this.redis.del(`${SEEN_PREFIX}:${message.MessageId}`);
      throw error;
    }
  }

  private async verify(message: SnsMessage, now: Date): Promise<SesRejection | null> {
    const host = signingCertHost(message.SigningCertURL);
    if (host === null) return 'bad_certificate_url';
    let pem: string;
    try {
      pem = await this.http.certificate(message.SigningCertURL);
    } catch (error) {
      this.logger.warn(
        `SNS signing certificate unavailable: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return 'certificate_unavailable';
    }
    return signatureVerifies(message, pem, host, now) ? null : 'bad_signature';
  }

  private async act(message: SnsMessage): Promise<SesEventResult> {
    if (message.Type === 'SubscriptionConfirmation') {
      if (snsHostOf(message.SubscribeURL) === null) {
        return { kind: 'rejected', why: 'bad_subscribe_url' };
      }
      await this.http.confirm(message.SubscribeURL);
      this.logger.log(`confirmed the SNS subscription to ${message.TopicArn}`);
      return { kind: 'confirmed' };
    }
    if (message.Type === 'UnsubscribeConfirmation') {
      this.logger.warn(`SNS reports the subscription to ${message.TopicArn} ended`);
      return { kind: 'ignored', why: 'unsubscribe_confirmation' };
    }
    const outcome = sesOutcome(message.Message);
    if (outcome.kind === 'ignored') return outcome;
    for (const address of outcome.addresses) {
      // oxlint-disable-next-line no-await-in-loop -- at most a hundred upserts; stop at the first failure
      await this.suppression.suppress({ channel: 'email', address, reason: outcome.kind });
    }
    this.logger.log(
      `SES ${outcome.kind}: ${String(outcome.addresses.length)} address(es) suppressed`,
    );
    return { kind: 'suppressed', reason: outcome.kind, count: outcome.addresses.length };
  }
}
