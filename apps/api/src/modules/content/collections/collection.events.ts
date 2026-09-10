/**
 * `collection.updated` — the one event collections publish (`COL-1`).
 *
 * One name for every write to a collection, for the reason `business.updated`
 * and `taxonomy.updated` give: the consumers all react the same way — a
 * follower's feed wakes, a cached public page revalidates, an editorial slot
 * pointing at it re-renders — and `payload.change` says which part moved. Nine
 * names would be nine subscriptions doing one thing.
 *
 * **A failed publish is logged and never thrown**, the trade every publisher in
 * this repository makes: the write is already committed, so the API's answer is
 * correct, and a lost event costs a stale cache until the next write rather
 * than a wrong one. That is also why the publish is *outside* the caller's
 * transaction where it can be — announcing a change that then rolled back is
 * the failure this ordering avoids.
 *
 * The exception is the calls that pass a `manager`: those are inside a
 * transaction because the counter and the row move together, and the event is
 * published from there so the code reads in one place. It is still
 * fire-and-forget, so a rollback leaves an event describing a change that did
 * not happen — which for a cache-invalidation event costs one unnecessary
 * revalidation. Making it exact would need an outbox, which ADR-003 records as
 * a deliberate non-goal.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import type { CollectionRow } from './entities/collection.entity.js';

/** Which part of the collection moved. */
export type CollectionChange =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'shared'
  | 'unshared'
  | 'item_added'
  | 'item_updated'
  | 'item_removed'
  | 'collaborator_joined'
  | 'collaborator_removed'
  | 'follower_added'
  | 'follower_removed';

@Injectable()
export class CollectionEvents {
  private readonly logger = new Logger(CollectionEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  /**
   * @param manager Present when the caller is inside a transaction. Unused by
   * the publish itself — the event bus is Redis, not this database — and
   * accepted so the call sites read the same inside and outside one.
   */
  async updated(
    collection: CollectionRow,
    change: CollectionChange,
    actorId: string,
    manager?: EntityManager,
  ): Promise<void> {
    void manager;
    try {
      await this.events.publish({
        name: 'collection.updated',
        actor: { type: 'user', id: actorId },
        subject: { type: 'collection', id: collection.id },
        payload: {
          change,
          collectionId: collection.id,
          ownerId: collection.ownerId,
          kind: collection.kind,
          // Carried because the first consumers are caches and feeds, and both
          // need to know whether anybody outside the owner can see it at all.
          visibility: collection.visibility,
        },
      });
    } catch (error) {
      this.logger.error(
        `Could not publish collection.updated for ${collection.id}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
