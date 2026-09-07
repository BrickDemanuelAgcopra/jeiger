/**
 * Publishes domain events to Redis Streams (ADR-003).
 *
 * The envelope is built here rather than by the caller, so `id`, `version` and
 * `occurredAt` are consistent across twenty-eight modules and a producer cannot
 * publish an event whose timestamp is the moment it *finished* rather than the
 * moment it happened.
 *
 * The write is validated against the schema before it goes out. Validating on
 * the way in as well as on the way out is not redundant: the consumer's
 * rejection happens in a different process, minutes later, and blames the wrong
 * code. This one blames the producer, synchronously.
 */

import { randomUUID } from 'node:crypto';

import {
  DomainEventEnvelopeSchema,
  type DomainEventEnvelope,
  type DomainEventName,
  type EventActor,
  type EventSubject,
} from '@jeiger/contracts';
import { Injectable, Logger } from '@nestjs/common';

import { InjectRedis } from '../redis/redis.decorators.js';
import type { RedisStreams } from '../redis/redis.types.js';
import { STREAM_MAX_LENGTH, streamKey } from './event-bus.constants.js';
import { encodeEnvelope } from './event-envelope.js';

export interface PublishDomainEvent {
  readonly name: DomainEventName;
  readonly actor: EventActor;
  readonly subject: EventSubject;
  readonly payload?: unknown;
  /** Bump when a payload gains a required field; consumers filter on it. */
  readonly version?: number;
  /** Threads one user action across modules (PDD §17). */
  readonly correlationId?: string;
  /** The event that directly produced this one, making a chain reconstructable. */
  readonly causationId?: string;
}

export interface PublishResult {
  readonly envelope: DomainEventEnvelope;
  /** The Redis Stream entry id, `<ms>-<seq>`. */
  readonly streamId: string;
}

@Injectable()
export class EventBusPublisher {
  private readonly logger = new Logger(EventBusPublisher.name);

  constructor(@InjectRedis('streams') private readonly redis: RedisStreams) {}

  async publish(input: PublishDomainEvent): Promise<PublishResult> {
    const envelope = DomainEventEnvelopeSchema.parse({
      id: randomUUID(),
      version: input.version ?? 1,
      occurredAt: new Date().toISOString(),
      name: input.name,
      actor: input.actor,
      subject: input.subject,
      payload: input.payload ?? null,
      ...(input.correlationId === undefined ? {} : { correlationId: input.correlationId }),
      ...(input.causationId === undefined ? {} : { causationId: input.causationId }),
    });

    return { envelope, streamId: await this.publishEnvelope(envelope) };
  }

  /**
   * Publish an envelope that already exists — a replay from the dead-letter
   * stream, or a redelivery from an outbox. Keeps the original `id` and
   * `occurredAt`, which is what makes a replay idempotent for consumers that
   * key on them.
   */
  async publishEnvelope(envelope: DomainEventEnvelope): Promise<string> {
    const streamId = await this.redis.xadd(
      streamKey(envelope.name),
      'MAXLEN',
      '~',
      STREAM_MAX_LENGTH,
      '*',
      ...encodeEnvelope(envelope),
    );

    if (streamId === null) {
      // XADD only answers nil for NOMKSTREAM, which this call does not use.
      throw new Error(`XADD returned nil for ${envelope.name}`);
    }

    this.logger.debug(`Published ${envelope.name} (${envelope.id}) as ${streamId}`);
    return streamId;
  }
}
