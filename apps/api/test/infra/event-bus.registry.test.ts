/**
 * Handler discovery (ADR-003).
 *
 * The registry is what makes `@OnDomainEvent` work, and the thing that goes
 * wrong silently is a subscription that stops being *found* — a decorator
 * rename, a provider shape the scan skips. Nothing fails; the module simply
 * never reacts again. So the sweep is exercised against a container-shaped
 * fake rather than only through a booted app.
 *
 * The grouping rule is asserted here too, because it is the whole delivery
 * semantics: one group per owning class means different classes fan out and
 * replicas of one class share.
 */

import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';

import { consumerGroupName, streamKey } from '../../src/infra/event-bus/event-bus.constants.js';
import type { EventBusConsumer } from '../../src/infra/event-bus/event-bus.consumer.js';
import { EventBusRegistry } from '../../src/infra/event-bus/event-bus.registry.js';
import { OnDomainEvent } from '../../src/infra/event-bus/on-domain-event.decorator.js';
import { FakeRedisStreams } from './support/fake-redis-streams.js';

class SettlementService {
  readonly seen: string[] = [];

  @OnDomainEvent('event.confirmed')
  onConfirmed(): void {
    this.seen.push('confirmed');
  }

  @OnDomainEvent('rps.result')
  onResult(): void {
    this.seen.push('result');
  }

  /** Not decorated: it must not become a subscription. */
  helper(): void {}
}

class NotificationService {
  @OnDomainEvent('event.confirmed')
  onConfirmed(): void {}
}

/** A provider with no subscriptions; the sweep must skip it. */
class PlainService {
  doWork(): void {}
}

/**
 * A `DiscoveryService` over a fixed list of instances.
 *
 * `getMetadataByDecorator` is delegated to the real implementation, so what is
 * faked is the container, not the metadata lookup the test is about.
 */
function registryOver(instances: object[]): EventBusRegistry {
  const real = new DiscoveryService({ values: () => [] } as never);
  const discovery = {
    getProviders: () =>
      instances.map((instance) => ({ instance, name: instance.constructor.name })),
    getMetadataByDecorator: real.getMetadataByDecorator.bind(real),
  } as unknown as DiscoveryService;

  return new EventBusRegistry(new FakeRedisStreams(), discovery, new MetadataScanner());
}

describe('EventBusRegistry.discoverHandlers', () => {
  it('finds every decorated method and binds it to its instance', () => {
    const service = new SettlementService();
    const handlers = registryOver([service]).discoverHandlers();

    expect(handlers.map((handler) => handler.eventName).toSorted()).toEqual([
      'event.confirmed',
      'rps.result',
    ]);

    // Bound, not detached: an unbound method would lose `this` and throw on the
    // first event rather than at boot.
    for (const handler of handlers) handler.handle({} as never);
    expect(service.seen.toSorted()).toEqual(['confirmed', 'result']);
  });

  it('ignores undecorated methods and providers with none', () => {
    const handlers = registryOver([new SettlementService(), new PlainService()]).discoverHandlers();

    expect(handlers.map((handler) => handler.methodName)).not.toContain('helper');
    expect(handlers.every((handler) => handler.owner === 'SettlementService')).toBe(true);
  });

  it('skips a provider with no instance', () => {
    // A lazily-resolved or scoped provider has `instance: null` in the wrapper.
    const discovery = {
      getProviders: () => [{ instance: null, name: 'Unresolved' }],
      getMetadataByDecorator: () => undefined,
    } as unknown as DiscoveryService;
    const registry = new EventBusRegistry(new FakeRedisStreams(), discovery, new MetadataScanner());

    expect(registry.discoverHandlers()).toEqual([]);
  });
});

describe('EventBusRegistry.buildConsumers', () => {
  it('gives each owning class its own consumer group', () => {
    // Two classes reacting to `event.confirmed` must both receive it, so they
    // cannot share a group.
    const registry = registryOver([new SettlementService(), new NotificationService()]);
    const consumers = registry.buildConsumers(registry.discoverHandlers());

    expect(consumers.map((consumer) => consumer.group).toSorted()).toEqual([
      consumerGroupName('NotificationService'),
      consumerGroupName('SettlementService'),
    ]);
  });

  it('subscribes one consumer to every stream its class handles', () => {
    const registry = registryOver([new SettlementService()]);
    const [consumer] = registry.buildConsumers(registry.discoverHandlers());

    expect(consumer?.streamKeys.toSorted()).toEqual(
      [streamKey('event.confirmed'), streamKey('rps.result')].toSorted(),
    );
  });

  it('distinguishes two replicas of the same class inside the group', () => {
    // Which is what lets XPENDING tell "another pod holds it" from "the pod
    // that held it is gone".
    const [first] = registryOver([new SettlementService()]).buildConsumers(
      registryOver([new SettlementService()]).discoverHandlers(),
    );
    const [second] = registryOver([new SettlementService()]).buildConsumers(
      registryOver([new SettlementService()]).discoverHandlers(),
    );

    expect(first?.group).toBe(second?.group);
    expect(first?.consumer).not.toBe(second?.consumer);
  });

  it('builds nothing from no handlers', () => {
    expect(registryOver([new PlainService()]).buildConsumers([])).toEqual([]);
  });
});

/** The consumers a booted registry is running. */
function registryConsumers(registry: EventBusRegistry): EventBusConsumer[] {
  return (registry as unknown as { consumers: EventBusConsumer[] }).consumers;
}

describe('EventBusRegistry lifecycle', () => {
  it('starts nothing, and says so, when no module subscribes yet', async () => {
    const registry = registryOver([new PlainService()]);

    await expect(registry.onApplicationBootstrap()).resolves.toBeUndefined();
    await expect(registry.onApplicationShutdown()).resolves.toBeUndefined();
  });

  it('starts a consumer per class and stops them on shutdown', async () => {
    const registry = registryOver([new SettlementService(), new NotificationService()]);

    await registry.onApplicationBootstrap();
    await expect(registry.onApplicationShutdown()).resolves.toBeUndefined();
  });

  it('creates every consumer group before any read loop starts', async () => {
    // P44 made this an order: while the consumers shared one connection, a group
    // created after the first loop started queued behind every running block
    // (api-core's boot passed two minutes). Each consumer owns its connection
    // since P72, so the order now only keeps the "consuming" log line true —
    // still asserted, because a regression here would be silent.
    const redis = new FakeRedisStreams();
    const calls: string[] = [];
    const xgroup = redis.xgroup.bind(redis);
    const xreadgroup = redis.xreadgroup.bind(redis);
    vi.spyOn(redis, 'xgroup').mockImplementation(((...args: Parameters<typeof redis.xgroup>) => {
      calls.push('xgroup');
      return xgroup(...args);
    }) as typeof redis.xgroup);
    vi.spyOn(redis, 'xreadgroup').mockImplementation(((
      ...args: Parameters<typeof redis.xreadgroup>
    ) => {
      calls.push('xreadgroup');
      return xreadgroup(...args);
    }) as typeof redis.xreadgroup);

    const real = new DiscoveryService({ values: () => [] } as never);
    const discovery = {
      getProviders: () =>
        [new SettlementService(), new NotificationService()].map((instance) => ({
          instance,
          name: instance.constructor.name,
        })),
      getMetadataByDecorator: real.getMetadataByDecorator.bind(real),
    } as unknown as DiscoveryService;
    const registry = new EventBusRegistry(redis, discovery, new MetadataScanner());

    await registry.onApplicationBootstrap();
    await registry.onApplicationShutdown();

    // Three groups: the settlement class's two streams and the notifier's one.
    expect(calls.filter((call) => call === 'xgroup')).toHaveLength(3);
    const firstRead = calls.indexOf('xreadgroup');
    expect(firstRead === -1 ? calls.length : firstRead).toBeGreaterThanOrEqual(3);
    expect(calls.slice(0, 3)).toEqual(['xgroup', 'xgroup', 'xgroup']);
  });

  it('drops the consumer connections before awaiting the loops, so shutdown does not wait out a BLOCK', async () => {
    // TASK-069. Each loop parks its connection on XREADGROUP … BLOCK; awaiting the
    // loops first made `app.close()` wait for the blocks. (The fake's `duplicate()`
    // returns itself, so both consumers' connections are this one object.)
    const redis = new FakeRedisStreams();
    let release: (() => void) | undefined;
    const parked = new Promise<never>((_resolve, reject) => {
      release = () => reject(new Error('Connection is closed.'));
    });
    const order: string[] = [];
    const disconnect = vi.fn(() => {
      order.push('disconnect');
      release?.();
    });
    Object.assign(redis, { disconnect });

    const real = new DiscoveryService({ values: () => [] } as never);
    const discovery = {
      getProviders: () =>
        [new SettlementService(), new NotificationService()].map((instance) => ({
          instance,
          name: instance.constructor.name,
        })),
      getMetadataByDecorator: real.getMetadataByDecorator.bind(real),
    } as unknown as DiscoveryService;
    const registry = new EventBusRegistry(redis, discovery, new MetadataScanner());
    await registry.onApplicationBootstrap();
    // From now on every read parks until the connection is dropped.
    vi.spyOn(redis, 'xreadgroup').mockImplementation(() => parked);
    await new Promise((resolve) => setTimeout(resolve, 10));

    const started = Date.now();
    await registry.onApplicationShutdown();

    // Once per consumer: two classes, two connections.
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(order).toEqual(['disconnect', 'disconnect']);
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('gives every consumer a connection of its own, and closes each on shutdown', async () => {
    // PRD §12 q432. Redis serves one connection's commands in order, so consumers
    // sharing one ran their 5 s blocking reads — and every XACK behind them — one
    // after another: with 23 consumers an event waited minutes. The shared
    // `streams` connection is duplicated once per consumer, and left alone.
    const shared = new FakeRedisStreams();
    const sharedXgroup = vi.spyOn(shared, 'xgroup');
    const copies: FakeRedisStreams[] = [];
    vi.spyOn(shared, 'duplicate').mockImplementation(() => {
      const copy = new FakeRedisStreams();
      copies.push(copy);
      return copy as never;
    });
    const real = new DiscoveryService({ values: () => [] } as never);
    const discovery = {
      getProviders: () =>
        [new SettlementService(), new NotificationService()].map((instance) => ({
          instance,
          name: instance.constructor.name,
        })),
      getMetadataByDecorator: real.getMetadataByDecorator.bind(real),
    } as unknown as DiscoveryService;
    const registry = new EventBusRegistry(shared, discovery, new MetadataScanner());

    await registry.onApplicationBootstrap();
    const reading = registryConsumers(registry).map(
      (consumer) => (consumer as unknown as { redis: unknown }).redis,
    );
    // The fakes answer a read at once, so the loops spin until halted: stop them
    // before asserting, or a failed expectation leaves the worker spinning.
    await registry.onApplicationShutdown();

    expect(copies).toHaveLength(2);
    expect(new Set(reading).size).toBe(2);
    expect(reading).not.toContain(shared);
    // The groups were created on the copies: nothing ran on the shared one.
    expect(sharedXgroup).not.toHaveBeenCalled();

    expect(copies.map((copy) => copy.disconnectCalls)).toEqual([1, 1]);
    expect(shared.disconnectCalls).toBe(0);
  });

  it('sweeps every consumer, and one failure does not stop the rest', async () => {
    const registry = registryOver([new SettlementService(), new NotificationService()]);
    await registry.onApplicationBootstrap();

    const sweeps = registryConsumers(registry).map((consumer, index) =>
      vi
        .spyOn(consumer, 'reclaimPending')
        .mockImplementation(() =>
          index === 0 ? Promise.reject(new Error('redis is down')) : Promise.resolve(0),
        ),
    );

    await expect(registry.sweepPending()).resolves.toBeUndefined();

    // A stranded message in one module's group must not be able to strand
    // every other module's.
    for (const sweep of sweeps) expect(sweep).toHaveBeenCalledOnce();

    await registry.onApplicationShutdown();
  });
});
