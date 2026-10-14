/* oxlint-disable no-await-in-loop -- consumer groups are created and swept one at
   a time: boot and the sweep are housekeeping, and doing them in order keeps the
   log readable and the load on Redis flat. */
/**
 * Finds every `@OnDomainEvent` handler and gives each owning class a consumer.
 *
 * Discovery rather than registration: a module declares its subscriptions next
 * to the code that reacts, and nothing has to be added to a central list — so a
 * handler cannot be deleted while its subscription lives on, which is how a
 * consumer group ends up accumulating a pending list nobody reads.
 *
 * Grouping is by *owning class*, which is what makes the two delivery
 * behaviours come out right (see `event-bus.consumer.ts`): different classes
 * fan out, replicas of one class share.
 *
 * ## One connection per consumer (PRD §12 q432)
 *
 * Every consumer parks its connection on `XREADGROUP … BLOCK READ_BLOCK_MS`,
 * and Redis serves one connection's commands strictly in order. Until P72 the
 * consumers shared the `streams` connection, so their blocking reads — and
 * every `XACK` and `XCLAIM` behind them — ran one after another: with 23
 * consumers in api-core an event waited rounds of blocks before its listener
 * read it. Measured at P72: **3.5–6 minutes** from `dating.swiped` to
 * `MatchCreatedListener`, which is how long a match took to appear after a
 * mutual like. After this change: the listener read it in the same
 * millisecond and `match.created` followed 98 ms after the like. The publisher had already been given its own connection for
 * the same reason (P29; its header has that measurement).
 *
 * So each consumer now reads through a `duplicate()` of the `streams`
 * connection — the options stay configured in one place — and all the blocks
 * run side by side. The price is one socket per consumer group per process
 * (23 in api-core, far inside Redis's default `maxclients` of 10,000 for any
 * replica count this platform runs); the benefit is that delivery is bounded
 * by the handler, not by the number of other modules that subscribe to
 * something.
 */

import { randomUUID } from 'node:crypto';

import type { DomainEventName } from '@jeiger/contracts';
import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';

import { InjectRedis } from '../redis/redis.decorators.js';
import type { RedisDuplicableStreams, RedisOwnedStreams } from '../redis/redis.types.js';
import { EventBusConsumer, type ConsumerBinding } from './event-bus.consumer.js';
import {
  consumerGroupName,
  consumerName,
  PENDING_RECLAIM_INTERVAL_MS,
} from './event-bus.constants.js';
import { isScriptMode } from '../script-mode/script-mode.js';
import { DOMAIN_EVENT_DECORATOR } from './on-domain-event.decorator.js';

/** One discovered subscription, before consumers are built. */
export interface DiscoveredHandler {
  /** The provider class name — the consumer group this handler belongs to. */
  readonly owner: string;
  readonly methodName: string;
  readonly eventName: DomainEventName;
  readonly handle: ConsumerBinding['handle'];
}

@Injectable()
export class EventBusRegistry implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(EventBusRegistry.name);
  private readonly consumers: EventBusConsumer[] = [];
  /** The connection each consumer reads through, one per consumer. See the header. */
  private readonly connections: RedisOwnedStreams[] = [];
  private reclaimTimer: NodeJS.Timeout | undefined;
  /**
   * Distinguishes two replicas of the same deployment inside one consumer
   * group, which is what lets `XAUTOCLAIM`/`XPENDING` tell "another pod holds
   * it" from "the pod that held it is gone".
   */
  private readonly instanceId = `${process.pid}-${randomUUID().slice(0, 8)}`;

  constructor(
    @InjectRedis('streams') private readonly redis: RedisDuplicableStreams,
    private readonly discovery: DiscoveryService,
    private readonly scanner: MetadataScanner,
  ) {}

  /** Every `@OnDomainEvent` method in the container, bound to its instance. */
  discoverHandlers(): DiscoveredHandler[] {
    const found: DiscoveredHandler[] = [];

    for (const wrapper of this.discovery.getProviders()) {
      const instance = wrapper.instance as Record<string, unknown> | null | undefined;
      if (!instance || typeof instance !== 'object') continue;

      const prototype: object | null = Object.getPrototypeOf(instance) as object | null;
      if (!prototype) continue;

      for (const methodName of this.scanner.getAllMethodNames(prototype)) {
        const eventName = this.discovery.getMetadataByDecorator(
          DOMAIN_EVENT_DECORATOR,
          wrapper,
          methodName,
        );
        if (typeof eventName !== 'string') continue;

        const method = instance[methodName];
        /* c8 ignore next -- getAllMethodNames only yields callable members. */
        if (typeof method !== 'function') continue;

        found.push({
          owner: wrapper.name,
          methodName,
          eventName: eventName as DomainEventName,
          handle: method.bind(instance) as ConsumerBinding['handle'],
        });
      }
    }

    return found;
  }

  /**
   * Groups discovered handlers into one consumer per owning class, each on a
   * connection of its own (see the header).
   */
  buildConsumers(handlers: readonly DiscoveredHandler[]): EventBusConsumer[] {
    const byOwner = new Map<string, ConsumerBinding[]>();

    for (const handler of handlers) {
      const binding: ConsumerBinding = {
        eventName: handler.eventName,
        handle: handler.handle,
        label: `${handler.owner}.${handler.methodName}`,
      };
      const existing = byOwner.get(handler.owner);
      if (existing) existing.push(binding);
      else byOwner.set(handler.owner, [binding]);
    }

    return [...byOwner].map(
      ([owner, bindings]) =>
        new EventBusConsumer(
          this.connectionFor(owner),
          consumerGroupName(owner),
          consumerName(owner, this.instanceId),
          bindings,
        ),
    );
  }

  /**
   * A duplicate of the `streams` connection for one consumer.
   *
   * The `error` listener is `RedisRegistry`'s and the publisher's, for their
   * reason: ioredis emits `error` on every failed reconnection attempt, and an
   * unhandled `error` event ends the process. Boot does not wait for it to
   * connect — the offline queue holds the first `XGROUP` until it does.
   */
  private connectionFor(owner: string): RedisOwnedStreams {
    const connection = this.redis.duplicate();
    connection.on('error', (error: Error) => {
      this.logger.warn(`Event bus connection for ${owner} error: ${error.message}`);
    });
    this.connections.push(connection);
    return connection;
  }

  async onApplicationBootstrap(): Promise<void> {
    // A script booting a deployable's root joins no consumer group and reads
    // nothing (`infra/script-mode`, TASK-108o). Publishing is unaffected.
    if (isScriptMode()) {
      this.logger.log('Script mode: the event bus is publish-only.');
      return;
    }
    const handlers = this.discoverHandlers();
    if (handlers.length === 0) {
      // Expected until the first module subscribes (P09 onward). Said out loud
      // so an *unexpected* zero — a decorator that stopped being discovered —
      // is visible in the boot log rather than silent.
      this.logger.log('No @OnDomainEvent handlers found; the event bus is publish-only.');
      return;
    }

    this.consumers.push(...this.buildConsumers(handlers));

    // Every group first, then every loop, so the boot log's "consuming" line
    // is true when it is written: every group exists before any read.
    for (const consumer of this.consumers) {
      await consumer.ensureGroups();
    }
    for (const consumer of this.consumers) {
      consumer.startReading();
    }

    this.reclaimTimer = setInterval(() => {
      void this.sweepPending();
    }, PENDING_RECLAIM_INTERVAL_MS);
    // Never the reason the process stays alive: a pod draining after SIGTERM
    // should not be held open by a housekeeping timer.
    this.reclaimTimer.unref();

    this.logger.log(
      `Event bus consuming: ${this.consumers.map((consumer) => consumer.group).join(', ')}`,
    );
  }

  /**
   * Stop every loop, promptly.
   *
   * Each consumer's connection is parked on `XREADGROUP … BLOCK
   * READ_BLOCK_MS`; awaiting the loops first would wait out a block (P69 found
   * this when the blocks were still queued on one shared connection, and
   * shutdown reached the 120 s test hook limit). So: halt every loop, then
   * **disconnect** every consumer connection, which rejects the parked reads at
   * once, then await the loops, which see they are halted and return. An entry
   * read but not yet acknowledged stays pending and is redelivered — the
   * at-least-once contract the bus already has. The shared `streams`
   * connection is not ours to close; `RedisRegistry` quits it.
   */
  async onApplicationShutdown(): Promise<void> {
    if (this.reclaimTimer) clearInterval(this.reclaimTimer);
    this.reclaimTimer = undefined;
    for (const consumer of this.consumers) consumer.halt();
    for (const connection of this.connections) connection.disconnect();
    await Promise.allSettled(this.consumers.map(async (consumer) => consumer.stop()));
    this.consumers.length = 0;
    this.connections.length = 0;
  }

  /**
   * Reclaims stale pending entries for every consumer this process runs.
   *
   * Public because the interval is not the only reason to run it: a failure in
   * one consumer must not stop the others, and that is a property worth
   * asserting directly rather than through a timer.
   */
  async sweepPending(): Promise<void> {
    for (const consumer of this.consumers) {
      try {
        await consumer.reclaimPending();
      } catch (error) {
        this.logger.warn(
          `Pending sweep failed for ${consumer.group}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
  }
}
