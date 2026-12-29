/**
 * The `SUBSCRIPTION_WRITER` implementation — see the port for why it exists.
 *
 * It is deliberately *not* part of `PlanService`. That service is the admin
 * console's: every one of its writes records an `admin_audit` row with an
 * actor, because an administrator granting somebody a plan is a decision
 * somebody made. A renewal arriving from Stripe has no actor and is not a
 * decision — auditing it would fill the append-only admin log with provider
 * traffic and bury the human decisions it exists to preserve. The provider's
 * own record of the change is the `webhook_events` row `commerce` keeps.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type { ProviderSubscriptionState } from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { UserSubscriptionRow } from '../entities/user-subscription.entity.js';
import type {
  SubscriptionWriterPort,
  SubscriptionWriteResult,
} from './subscription-writer.port.js';

@Injectable()
export class SubscriptionWriterService implements SubscriptionWriterPort {
  private readonly logger = new Logger(SubscriptionWriterService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly events: EventBusPublisher,
  ) {}

  async project(state: ProviderSubscriptionState): Promise<SubscriptionWriteResult> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(UserSubscriptionRow, {
        where: { store: state.store, externalId: state.externalId },
        lock: { mode: 'pessimistic_write' },
      });

      const renewsAt = state.renewsAt === null ? null : new Date(state.renewsAt);
      const endsAt = state.endsAt === null ? null : new Date(state.endsAt);

      if (existing === null) {
        const created = await manager.save(
          manager.create(UserSubscriptionRow, {
            userId: state.userId,
            planId: state.planId,
            status: state.status,
            renewsAt,
            endsAt,
            store: state.store,
            externalId: state.externalId,
            // TASK-324 · fixed when the row is made: a subscription never moves listing.
            businessId: state.businessId ?? null,
          }),
        );
        return {
          subscriptionId: created.id,
          outcome: 'created' as const,
          userId: created.userId,
          businessId: created.businessId,
        };
      }

      /*
       * Property 3: only publish when something an entitlement depends on
       * moved. Stripe sends `customer.subscription.updated` for metadata edits
       * too, and an event per delivery would drop every subscriber's cache on a
       * provider housekeeping sweep.
       */
      const unchanged =
        existing.status === state.status &&
        existing.planId === state.planId &&
        sameInstant(existing.renewsAt, renewsAt) &&
        sameInstant(existing.endsAt, endsAt);

      if (unchanged) {
        return {
          subscriptionId: existing.id,
          outcome: 'unchanged' as const,
          userId: existing.userId,
          businessId: existing.businessId,
        };
      }

      await manager.update(
        UserSubscriptionRow,
        { id: existing.id },
        { planId: state.planId, status: state.status, renewsAt, endsAt },
      );
      return {
        subscriptionId: existing.id,
        outcome: 'updated' as const,
        userId: existing.userId,
        businessId: existing.businessId,
      };
    });

    if (outcome.outcome !== 'unchanged') await this.announce(outcome.userId, outcome.businessId);
    return { subscriptionId: outcome.subscriptionId, outcome: outcome.outcome };
  }

  async endByExternalId(
    store: ProviderSubscriptionState['store'],
    externalId: string,
    endsAt: Date,
  ): Promise<SubscriptionWriteResult | null> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const existing = await manager.findOne(UserSubscriptionRow, {
        where: { store, externalId },
        lock: { mode: 'pessimistic_write' },
      });
      if (existing === null) return null;

      if (existing.status === 'cancelled' || existing.status === 'expired') {
        return {
          subscriptionId: existing.id,
          outcome: 'unchanged' as const,
          userId: existing.userId,
          businessId: existing.businessId,
        };
      }

      await manager.update(
        UserSubscriptionRow,
        { id: existing.id },
        { status: 'cancelled', endsAt },
      );
      return {
        subscriptionId: existing.id,
        outcome: 'updated' as const,
        userId: existing.userId,
        businessId: existing.businessId,
      };
    });

    if (outcome === null) return null;
    if (outcome.outcome !== 'unchanged') await this.announce(outcome.userId, outcome.businessId);
    return { subscriptionId: outcome.subscriptionId, outcome: outcome.outcome };
  }

  /**
   * Failures are logged, never thrown, and never roll anything back.
   *
   * The same trade `PlanService.publish` makes: the change is committed by this
   * point, so a failed publish costs a stale cache entry for at most
   * `entitlement.cache_ttl_seconds`, not a wrong authorization decision.
   */
  private async announce(userId: string, businessId: string | null): Promise<void> {
    try {
      await this.events.publish({
        name: 'subscription.changed',
        // `system`, not `admin`: nobody at JEIGER decided this. A renewal is
        // the provider telling us what happened.
        actor: { type: 'system' },
        subject: { type: 'user', id: userId },
        // TASK-324 · the listing whose add-ons changed, so its entry is dropped too.
        payload: businessId === null ? { userId } : { userId, businessId },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish subscription.changed for user ${userId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}

/** Two nullable instants, compared by value. `null === null` is unchanged. */
function sameInstant(left: Date | null, right: Date | null): boolean {
  if (left === null || right === null) return left === right;
  return left.getTime() === right.getTime();
}
