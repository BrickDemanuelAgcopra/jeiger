/**
 * `@OnDomainEvent('rps.result')` — subscribe a method to a domain event.
 *
 * Built on `DiscoveryService.createDecorator`, so the registry finds handlers by
 * metadata rather than by a hand-maintained list. A module declares what it
 * reacts to next to the code that reacts, which is the only arrangement where
 * deleting the handler also unsubscribes it.
 *
 * The event name is typed as `DomainEventName`, so subscribing to an event that
 * does not exist — or to one whose name has changed — is a compile error rather
 * than a consumer group that never receives anything.
 */

import type { DomainEventEnvelope, DomainEventName } from '@jeiger/contracts';
import { DiscoveryService } from '@nestjs/core';

/** @internal — the registry reads metadata through this; use {@link OnDomainEvent}. */
export const DOMAIN_EVENT_DECORATOR = DiscoveryService.createDecorator<DomainEventName>();

/**
 * The method may return anything; only a rejection matters, because that is
 * what leaves the message unacknowledged and therefore redelivered.
 *
 * Handlers **must be idempotent**: Redis Streams give at-least-once delivery
 * (ADR-003), so a handler that has already run may run again after a consumer
 * dies between doing the work and acknowledging.
 */
export type DomainEventHandler = (envelope: DomainEventEnvelope) => unknown | Promise<unknown>;

export function OnDomainEvent(name: DomainEventName): MethodDecorator {
  return DOMAIN_EVENT_DECORATOR(name);
}
