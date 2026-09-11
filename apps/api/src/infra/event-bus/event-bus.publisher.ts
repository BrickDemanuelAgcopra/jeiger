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
 *
 * ## The publisher owns its own connection, and that is not tidiness
 *
 * `EventBusRegistry` runs every consumer's `XREADGROUP … BLOCK 5000` on the
 * shared `streams` connection — deliberately, and its own header says why:
 * "fanning them out would issue N concurrent blocking reads on one connection".
 *
 * What that arrangement did not account for is the **publisher**. Redis serves
 * one connection's commands in order, so an `XADD` issued while a blocking read
 * is in flight waits for that read to return — and with several consumer groups
 * looping back to back, a publish waits behind all of them.
 *
 * Measured on the local stack, which runs four consumer groups: **every** write
 * that published an event took 14–20 seconds — 3 and 4 times `READ_BLOCK_MS`,
 * which is the tell — with PostgreSQL idle throughout and Redis answering
 * `PING` in 0.1 ms. After this change the same writes take 0.25 s and the
 * `XADD` itself 1–3 ms. Found by `apps/web`'s P29 wishlist flow, whose
 * ten-second client timeout it exceeded.
 *
 * So this duplicates the connection. One extra socket per process, and every
 * publish is immediate again. The consumers keep the serialisation they were
 * designed with.
 */

import { randomUUID } from 'node:crypto';

import {
  DomainEventEnvelopeSchema,
  type DomainEventEnvelope,
  type DomainEventName,
  type EventActor,
  type EventSubject,
} from '@jeiger/contracts';
import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';

import { InjectRedis } from '../redis/redis.decorators.js';
import type { RedisDuplicableStreams, RedisOwnedStreams } from '../redis/redis.types.js';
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
export class EventBusPublisher implements OnApplicationShutdown {
  private readonly logger = new Logger(EventBusPublisher.name);

  /**
   * A connection of this publisher's own. See the header.
   *
   * `duplicate()` copies the options — the URL, the password, the TLS settings,
   * the key prefix — so there is one place those are configured
   * (`redis.factory.ts`) and this cannot drift from it. The `error` listener is
   * the same one `RedisRegistry` attaches and for the same reason: ioredis emits
   * `error` on every failed reconnection attempt, and an unhandled `error`
   * event ends the process.
   */
  private readonly connection: RedisOwnedStreams;

  constructor(@InjectRedis('streams') shared: RedisDuplicableStreams) {
    const connection = shared.duplicate();
    connection.on('error', (error: Error) => {
      this.logger.warn(`Event bus publisher connection error: ${error.message}`);
    });
    this.connection = connection;
  }

  /** Closed with the rest of the process, letting in-flight publishes finish. */
  async onApplicationShutdown(): Promise<void> {
    await this.connection.quit().catch(() => undefined);
  }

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
    const streamId = await this.connection.xadd(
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
