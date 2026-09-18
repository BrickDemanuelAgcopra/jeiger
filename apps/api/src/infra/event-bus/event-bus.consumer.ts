/* oxlint-disable no-await-in-loop -- stream entries are handled strictly in order.
   Redis Streams guarantee ordering per stream, and a handler that observes
   `event.sent` after `event.confirmed` is a bug the parallel version would create. */
/**
 * One consumer group's read loop over the streams it subscribes to (ADR-003).
 *
 * The shape of the thing:
 *
 *  - **Group per handler class.** Two classes handling `event.confirmed` each
 *    get their own group and therefore both see every event (fan-out); two
 *    replicas of the *same* class share a group and split the work (balance).
 *    That is the distinction a group name has to encode, and the class is the
 *    only thing that encodes it correctly.
 *  - **Acknowledge only on success.** A handler that throws leaves the entry in
 *    the group's pending list, where the reclaim sweep finds it. Acknowledging
 *    first and hoping would turn every crashed handler into a lost event.
 *  - **Poison messages go to a dead-letter stream**, not round the loop forever.
 *    Redis exposes a delivery count only through `XPENDING`, which is why the
 *    sweep reads it there rather than trusting an in-process counter that a
 *    restart would reset.
 */

import type { DomainEventEnvelope, DomainEventName } from '@jeiger/contracts';
import { Logger } from '@nestjs/common';

import type { RedisStreams } from '../redis/redis.types.js';
import {
  DEAD_LETTER_STREAM,
  MAX_DELIVERY_ATTEMPTS,
  PENDING_RECLAIM_IDLE_MS,
  READ_BATCH_SIZE,
  READ_BLOCK_MS,
  STREAM_MAX_LENGTH,
  streamKey,
} from './event-bus.constants.js';
import { decodeEnvelope } from './event-envelope.js';
import type { DomainEventHandler } from './on-domain-event.decorator.js';

/** One entry as it comes back from `XREADGROUP` or `XCLAIM`. */
type Entry = [id: string, fields: string[] | null];

export interface ConsumerBinding {
  readonly eventName: DomainEventName;
  readonly handle: DomainEventHandler;
  /** For log lines: `SettlementService.onEventConfirmed`. */
  readonly label: string;
}

/**
 * `XREADGROUP` answers `[[key, entries], ...]`, but `unknown` until proven.
 * Parsing defensively rather than casting keeps a protocol surprise from
 * becoming a `TypeError` inside the loop that then stops consuming.
 */
function parseReadReply(reply: unknown): [string, Entry[]][] {
  if (!Array.isArray(reply)) return [];
  const streams: [string, Entry[]][] = [];

  for (const item of reply) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const [key, entries] = item as [unknown, unknown];
    if (typeof key !== 'string' || !Array.isArray(entries)) continue;
    streams.push([key, parseEntries(entries)]);
  }
  return streams;
}

function parseEntries(entries: readonly unknown[]): Entry[] {
  const parsed: Entry[] = [];
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [id, fields] = entry as [unknown, unknown];
    if (typeof id !== 'string') continue;
    parsed.push([id, Array.isArray(fields) ? (fields as string[]) : null]);
  }
  return parsed;
}

/** `XPENDING` extended form answers `[id, consumer, idleMs, deliveryCount]` per entry. */
function parsePendingReply(reply: unknown): { id: string; deliveryCount: number }[] {
  if (!Array.isArray(reply)) return [];
  const pending: { id: string; deliveryCount: number }[] = [];

  for (const item of reply) {
    if (!Array.isArray(item) || item.length < 4) continue;
    const id: unknown = item[0];
    const deliveryCount = Number(item[3]);
    if (typeof id === 'string' && Number.isFinite(deliveryCount)) {
      pending.push({ id, deliveryCount });
    }
  }
  return pending;
}

export class EventBusConsumer {
  private readonly logger: Logger;
  private readonly bindings: ReadonlyMap<DomainEventName, ConsumerBinding[]>;
  private readonly eventByStreamKey: ReadonlyMap<string, DomainEventName>;
  private running = false;
  private loop: Promise<void> | undefined;

  constructor(
    private readonly redis: RedisStreams,
    readonly group: string,
    readonly consumer: string,
    bindings: readonly ConsumerBinding[],
  ) {
    this.logger = new Logger(`EventBus:${group}`);

    const byEvent = new Map<DomainEventName, ConsumerBinding[]>();
    for (const binding of bindings) {
      const existing = byEvent.get(binding.eventName);
      if (existing) existing.push(binding);
      else byEvent.set(binding.eventName, [binding]);
    }
    this.bindings = byEvent;
    this.eventByStreamKey = new Map([...byEvent.keys()].map((name) => [streamKey(name), name]));
  }

  get streamKeys(): string[] {
    return [...this.eventByStreamKey.keys()];
  }

  /**
   * Creates the consumer group on each subscribed stream.
   *
   * Groups are created at `0` rather than `$`: a group created at `$` skips
   * everything already in the stream, so a deployment that adds a subscriber
   * would silently miss every event published before it started.
   *
   * Separate from {@link start} so a test can drive `readOnce` and
   * `reclaimPending` deterministically without a background loop racing it for
   * the same entries.
   */
  async ensureGroups(): Promise<void> {
    for (const key of this.streamKeys) {
      try {
        await this.redis.xgroup('CREATE', key, this.group, '0', 'MKSTREAM');
      } catch (error) {
        // BUSYGROUP means it already exists, which is the normal case on every
        // boot after the first.
        if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
      }
    }
  }

  /** Creates the groups, then reads continuously until {@link stop}. */
  async start(): Promise<void> {
    if (this.running || this.bindings.size === 0) return;

    await this.ensureGroups();
    this.startReading();
  }

  /**
   * Starts the read loop, assuming {@link ensureGroups} has already run.
   *
   * Split out of `start` for `EventBusRegistry`: every consumer in a process
   * shares one `streams` connection, and a running loop parks that connection
   * on `XREADGROUP … BLOCK` for up to `READ_BLOCK_MS`. A later consumer's
   * `XGROUP CREATE` queues behind every loop already started, so starting
   * consumers one at a time made boot time grow with the product of consumers
   * and streams — past two minutes once P44 added a fourth-stream consumer.
   */
  startReading(): void {
    if (this.running || this.bindings.size === 0) return;
    this.running = true;
    this.loop = this.run();
  }

  /**
   * Stops the loop.
   *
   * The in-flight blocking read is left to time out rather than cancelled; the
   * caller disconnects the streams connection afterwards, which is what makes
   * shutdown prompt instead of waiting out a full BLOCK window.
   */
  async stop(): Promise<void> {
    this.halt();
    await this.loop;
    this.loop = undefined;
  }

  /**
   * Ask the loop to end after its current read, without waiting for it — so
   * `EventBusRegistry` can halt every consumer, drop the shared connection
   * their reads are parked on, and only then await the loops (TASK-069).
   */
  halt(): void {
    this.running = false;
  }

  /** One read pass. Exposed so tests can drive the loop deterministically. */
  async readOnce(blockMs = READ_BLOCK_MS): Promise<number> {
    const keys = this.streamKeys;
    if (keys.length === 0) return 0;

    const reply = await this.redis.xreadgroup(
      'GROUP',
      this.group,
      this.consumer,
      'COUNT',
      READ_BATCH_SIZE,
      'BLOCK',
      blockMs,
      'STREAMS',
      ...keys,
      // One `>` per stream: "entries never delivered to this group".
      ...keys.map(() => '>'),
    );

    let handled = 0;
    for (const [key, entries] of parseReadReply(reply)) {
      for (const entry of entries) {
        await this.consumeEntry(key, entry);
        handled += 1;
      }
    }
    return handled;
  }

  /**
   * Re-delivers entries this group claimed but never acknowledged.
   *
   * Entries idle for longer than {@link PENDING_RECLAIM_IDLE_MS} belong to a
   * consumer that is gone — killed mid-handler, OOM-reaped, rescheduled — and
   * without this they would sit in the pending list forever.
   *
   * @returns how many entries were reclaimed, whether handled or dead-lettered.
   */
  async reclaimPending(minIdleMs = PENDING_RECLAIM_IDLE_MS): Promise<number> {
    let reclaimed = 0;

    for (const key of this.streamKeys) {
      const pending = parsePendingReply(
        await this.redis.xpending(key, this.group, 'IDLE', minIdleMs, '-', '+', READ_BATCH_SIZE),
      );

      for (const { id, deliveryCount } of pending) {
        const claimed = parseEntries(
          await this.redis.xclaim(key, this.group, this.consumer, minIdleMs, id),
        );
        // Empty means another consumer claimed it first, or it was acknowledged
        // between the XPENDING and the XCLAIM. Either way it is not ours.
        const entry = claimed[0];
        if (!entry) continue;

        reclaimed += 1;

        // `deliveryCount` was read before this claim, so the entry has now been
        // delivered `deliveryCount + 1` times.
        if (deliveryCount >= MAX_DELIVERY_ATTEMPTS) {
          await this.deadLetter(
            key,
            entry[0],
            entry[1],
            `unacknowledged after ${deliveryCount + 1} deliveries`,
          );
          await this.redis.xack(key, this.group, entry[0]);
          continue;
        }

        await this.consumeEntry(key, entry);
      }
    }

    return reclaimed;
  }

  private async run(): Promise<void> {
    while (this.running) {
      try {
        await this.readOnce();
      } catch (error) {
        if (!this.running) return;
        this.logger.error(
          `Read loop error: ${error instanceof Error ? error.message : String(error)}`,
        );
        // A tight loop against a Redis that is down would spin a core; the
        // block window is already the natural pacing for the healthy case.
        await new Promise((resolve) => setTimeout(resolve, READ_BLOCK_MS));
      }
    }
  }

  private async consumeEntry(key: string, [id, fields]: Entry): Promise<void> {
    const eventName = this.eventByStreamKey.get(key);
    /* c8 ignore next -- unreachable: the key came from our own STREAMS list. */
    if (!eventName) return;

    let envelope: DomainEventEnvelope;
    try {
      envelope = decodeEnvelope(fields);
    } catch (error) {
      // Retrying will not make it parse. Record it and acknowledge, or it
      // blocks the pending list behind a message nobody can ever handle.
      await this.deadLetter(
        key,
        id,
        fields,
        error instanceof Error ? error.message : String(error),
      );
      await this.redis.xack(key, this.group, id);
      return;
    }

    for (const binding of this.bindings.get(eventName) ?? []) {
      try {
        await binding.handle(envelope);
      } catch (error) {
        this.logger.warn(
          `${binding.label} failed for ${eventName} (${envelope.id}); leaving ${id} pending: ` +
            `${error instanceof Error ? error.message : String(error)}`,
        );
        // Deliberately not acknowledged: the reclaim sweep brings it back.
        return;
      }
    }

    await this.redis.xack(key, this.group, id);
  }

  private async deadLetter(
    key: string,
    id: string,
    fields: string[] | null,
    reason: string,
  ): Promise<void> {
    this.logger.error(`Dead-lettering ${key}/${id} for group ${this.group}: ${reason}`);
    await this.redis.xadd(
      DEAD_LETTER_STREAM,
      'MAXLEN',
      '~',
      STREAM_MAX_LENGTH,
      '*',
      'sourceStream',
      key,
      'sourceId',
      id,
      'group',
      this.group,
      'reason',
      reason,
      'deadLetteredAt',
      new Date().toISOString(),
      // The original fields, so a replay tool can rebuild the envelope with
      // `decodeEnvelope` without having to reach back into the source stream —
      // which MAXLEN trimming may already have removed.
      'entry',
      JSON.stringify(fields ?? []),
    );
  }
}
