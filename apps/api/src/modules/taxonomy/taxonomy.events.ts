/**
 * `taxonomy.updated` — the one event this module publishes.
 *
 * One name for every write here, because every consumer of it reacts the same
 * way: P21 reindexes whatever the change touched, P28's cached navigation
 * revalidates. Six names would be six subscriptions doing one thing;
 * `subject.type` says which table moved and `payload.action` says what happened
 * to it, so a consumer that does care can filter.
 *
 * **A failed publish is logged and never thrown.** The change is committed by
 * the time this runs, so the API's answer is already correct; a lost event
 * costs a stale index entry until the next reindex, not a wrong write. The
 * trade `PlanService` and `FlagsService` both make, in the same words.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import type { TaxonomyEntityType } from './taxonomy.constants.js';

export interface TaxonomyChange {
  readonly entityType: TaxonomyEntityType;
  readonly entityId: string;
  /** The dotted verb from `TAXONOMY_AUDIT_ACTIONS`, so log and event agree. */
  readonly action: string;
  readonly actorId: string | null;
  /** Anything a consumer needs to act without re-reading — a merge's target. */
  readonly detail?: Record<string, unknown>;
}

@Injectable()
export class TaxonomyEvents {
  private readonly logger = new Logger(TaxonomyEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async publish(change: TaxonomyChange): Promise<void> {
    try {
      await this.events.publish({
        name: 'taxonomy.updated',
        actor: change.actorId === null ? { type: 'system' } : { type: 'admin', id: change.actorId },
        subject: { type: change.entityType, id: change.entityId },
        payload: {
          action: change.action,
          entityType: change.entityType,
          entityId: change.entityId,
          ...change.detail,
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish taxonomy.updated for ${change.entityType} ${change.entityId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
