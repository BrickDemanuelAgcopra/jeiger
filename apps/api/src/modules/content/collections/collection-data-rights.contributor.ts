/**
 * What collections erase and export for one person (`AUTH-6`, `COL-1`).
 *
 * Four kinds of row carry an account id, and only the first is obviously
 * theirs:
 *
 *  1. **Collections they own.** Deleted, and everything hanging off them goes
 *     by cascade — items, collaborators, follows, reports, editorial slots.
 *     Somebody else's saved copy of a place is not affected, because a
 *     collection is not shared storage.
 *  2. **Items they added to *other* people's collections.** `added_by` is a
 *     personal identifier and is not nullable, so the row cannot be kept
 *     anonymously. A collaborative trip list loses the entries this person
 *     contributed, which is the honest outcome of erasing who contributed them.
 *  3. **Their collaborations and follows.** Both are relationships between a
 *     person and a list; leaving either would leave a record of what they were
 *     interested in.
 *  4. **The reports they filed.** A report carries `reporter_id`; leaving it
 *     would leave a record of who complained about what.
 *
 * The counters on the collections that survive are **recomputed from the rows**
 * rather than decremented, because an erasure is the one place where "how many
 * did we remove" is not known before the sweep runs — and a redelivered erasure
 * that decremented twice would drive a counter below zero into its `CHECK`.
 *
 * Idempotent throughout: a redelivered erasure finds nothing and succeeds,
 * which is what `ErasureService`'s retry needs.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { CollectionStore } from './collection.store.js';

@Injectable()
export class CollectionDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: CollectionStore,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'collections',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const removed = await this.dataSource.transaction(async (manager) =>
      this.store.eraseFor(userId, manager),
    );
    return { removed };
  }

  /**
   * Everything this module holds about the person, as JSON.
   *
   * Their collections with their contents, the collections they joined or
   * follow, and nothing about anybody else: a collaborative collection appears
   * as its id and name, not as the other members' saved places.
   */
  private async exportFor(userId: string): Promise<unknown> {
    const owned = await this.store.ownedRaw(userId);
    const items = await Promise.all(
      owned.map(async (collection) => ({
        id: collection.id,
        kind: collection.kind,
        name: collection.name,
        description: collection.description,
        visibility: collection.visibility,
        createdAt: collection.createdAt.toISOString(),
        items: (await this.store.listItems(collection.id)).map((item) => ({
          entityType: item.entityType,
          entityId: item.entityId,
          note: item.note,
          addedAt: item.createdAt.toISOString(),
        })),
      })),
    );

    const collaborations = await this.store.listCollaborations(userId);
    const follows = await this.store.listFollows(userId);

    return {
      collections: items,
      collaborations: collaborations.map((row) => ({
        collectionId: row.collectionId,
        status: row.status,
        invitedAt: row.invitedAt.toISOString(),
        respondedAt: row.respondedAt?.toISOString() ?? null,
      })),
      follows: follows.map((row) => ({
        collectionId: row.collectionId,
        followedAt: row.createdAt.toISOString(),
      })),
    };
  }
}
