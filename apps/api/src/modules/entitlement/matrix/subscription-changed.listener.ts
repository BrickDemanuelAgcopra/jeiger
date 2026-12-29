/**
 * `subscription.changed` → drop that account's entitlement cache (PDD §6,
 * "cached in Redis, invalidated on plan change").
 *
 * The listener is why the cache TTL is a *bound on a bug* rather than the
 * mechanism: an upgrade takes effect on the next request, not up to a minute
 * later. Sixty seconds between paying for Premium and being able to use it is a
 * support ticket every time.
 *
 * **It is a domain event rather than a service call**, because the module that
 * changes a subscription is `commerce` (P26) and it must not import this one —
 * CLAUDE.md's module rule, and the same reasoning `user.mode_changed` is
 * published for. `PlanService` publishes it for the writes it makes itself, and
 * P26's Stripe webhook handler will publish it for the ones it makes.
 *
 * **It is idempotent**, which the decorator requires: Redis Streams are
 * at-least-once (ADR-003), and deleting a cache key twice is deleting a cache
 * key.
 *
 * **A malformed payload is dropped, not retried.** The subject id is the
 * account; without one there is nothing to invalidate, and re-delivering
 * forever would fill the pending-entries list with a message no redelivery can
 * make sense of. It is logged at `warn` so a publisher with the wrong shape is
 * visible.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { EntitlementMatrixService } from './entitlement-matrix.service.js';

/** What the listener reads out of the payload, when the subject is not the account. */
interface SubscriptionChangedPayload {
  readonly userId?: unknown;
  /** TASK-324 · the listing an add-on was bought for, when the change was to one. */
  readonly businessId?: unknown;
}

@Injectable()
export class SubscriptionChangedListener {
  private readonly logger = new Logger(SubscriptionChangedListener.name);

  constructor(private readonly matrix: EntitlementMatrixService) {}

  @OnDomainEvent('subscription.changed')
  async onSubscriptionChanged(envelope: DomainEventEnvelope): Promise<void> {
    const businessId = (envelope.payload as SubscriptionChangedPayload | null | undefined)
      ?.businessId;
    if (typeof businessId === 'string' && businessId.length > 0) {
      await this.matrix.invalidateListing(businessId);
    }

    const userId = accountOf(envelope);
    if (userId === undefined) {
      this.logger.warn(
        `subscription.changed ${envelope.id} names no account, so nothing was invalidated`,
      );
      return;
    }

    await this.matrix.invalidate(userId);
  }
}

/**
 * The account the event is about.
 *
 * Read from `subject` when the subject *is* the user, and from the payload
 * otherwise — a publisher whose subject is the subscription row still has to
 * say whose it is. Accepting both shapes here rather than fixing one is
 * deliberate: P26 owns the publisher and this listener should not be the reason
 * its envelope has to be a particular way.
 */
function accountOf(envelope: DomainEventEnvelope): string | undefined {
  if (envelope.subject.type === 'user') return envelope.subject.id;

  const payload = envelope.payload as SubscriptionChangedPayload | null | undefined;
  const userId = payload?.userId;
  return typeof userId === 'string' && userId.length > 0 ? userId : undefined;
}
