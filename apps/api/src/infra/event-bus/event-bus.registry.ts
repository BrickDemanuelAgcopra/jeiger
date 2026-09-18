/* oxlint-disable no-await-in-loop -- consumer groups are created and swept one at
   a time on purpose: fanning them out would issue N concurrent blocking reads on
   one connection. */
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
import type { RedisDisconnectable, RedisStreams } from '../redis/redis.types.js';
import { EventBusConsumer, type ConsumerBinding } from './event-bus.consumer.js';
import {
  consumerGroupName,
  consumerName,
  PENDING_RECLAIM_INTERVAL_MS,
} from './event-bus.constants.js';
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
  private reclaimTimer: NodeJS.Timeout | undefined;
  /**
   * Distinguishes two replicas of the same deployment inside one consumer
   * group, which is what lets `XAUTOCLAIM`/`XPENDING` tell "another pod holds
   * it" from "the pod that held it is gone".
   */
  private readonly instanceId = `${process.pid}-${randomUUID().slice(0, 8)}`;

  constructor(
    @InjectRedis('streams') private readonly redis: RedisStreams,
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

  /** Groups discovered handlers into one consumer per owning class. */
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
          this.redis,
          consumerGroupName(owner),
          consumerName(owner, this.instanceId),
          bindings,
        ),
    );
  }

  async onApplicationBootstrap(): Promise<void> {
    const handlers = this.discoverHandlers();
    if (handlers.length === 0) {
      // Expected until the first module subscribes (P09 onward). Said out loud
      // so an *unexpected* zero — a decorator that stopped being discovered —
      // is visible in the boot log rather than silent.
      this.logger.log('No @OnDomainEvent handlers found; the event bus is publish-only.');
      return;
    }

    this.consumers.push(...this.buildConsumers(handlers));

    // Every group first, then every loop. The loops share one connection and
    // park it on a blocking read, so a group created after the first loop starts
    // waits behind all of them — see `EventBusConsumer.startReading`.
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
   * Every consumer parks the one shared `streams` connection on
   * `XREADGROUP … BLOCK READ_BLOCK_MS`, and Redis serves a connection's
   * commands in order, so awaiting the loops first meant waiting out every
   * queued block in turn — shutdown grew with the number of consumers and
   * reached the 120 s test hook limit at P69's (a pod's SIGTERM drain pays the
   * same). So: halt every loop, then **disconnect** the connection (only the
   * consumers use it; the publisher reads through its own duplicate), which
   * rejects the parked reads at once, then await the loops, which see they are
   * halted and return. An entry read but not yet acknowledged stays pending and
   * is redelivered — the at-least-once contract the bus already has.
   */
  async onApplicationShutdown(): Promise<void> {
    if (this.reclaimTimer) clearInterval(this.reclaimTimer);
    this.reclaimTimer = undefined;
    for (const consumer of this.consumers) consumer.halt();
    if (this.consumers.length > 0 && isDisconnectable(this.redis)) this.redis.disconnect();
    await Promise.allSettled(this.consumers.map(async (consumer) => consumer.stop()));
    this.consumers.length = 0;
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

function isDisconnectable(value: unknown): value is RedisDisconnectable {
  return typeof (value as Partial<RedisDisconnectable>).disconnect === 'function';
}
