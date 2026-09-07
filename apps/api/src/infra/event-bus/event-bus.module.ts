/**
 * Domain events on Redis Streams (ADR-003, PDD §3).
 *
 * The one way JEIGER modules talk to each other: "modules communicate via
 * domain events on Redis Streams; cross-module reads go through service
 * interfaces, never direct table access".
 *
 * Global, so any module can publish and any provider can carry an
 * `@OnDomainEvent` method without importing this module explicitly —
 * subscriptions are discovered, not registered.
 */

import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';

import { EventBusPublisher } from './event-bus.publisher.js';
import { EventBusRegistry } from './event-bus.registry.js';

@Global()
@Module({
  imports: [DiscoveryModule],
  providers: [EventBusPublisher, EventBusRegistry],
  exports: [EventBusPublisher, EventBusRegistry],
})
export class EventBusModule {}
