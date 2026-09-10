/**
 * The two default collections, created when an account is (`COL-1`).
 *
 * Feature map §18 row 1: `default "Want to go" & Wishlist collections`, and
 * TASK-022's first acceptance criterion is that they exist **on registration**.
 * `modules/content` may not read `users` and `modules/identity` may not know
 * that collections exist, so an event is the only mechanism CLAUDE.md leaves —
 * `user.registered`, published after the account's transaction commits.
 *
 * ## Two paths, one insert, and why both are needed
 *
 * The handler here is what makes "on registration" true for an account that
 * never opens the collections tab — which matters, because `COL-2` gifts *from*
 * a shared Wishlist and a person can be sent a gift link before they have ever
 * looked at one.
 *
 * `CollectionService.listMine` calls the same insert on every read. That is not
 * redundancy for its own sake: the bus is at-least-once and therefore also
 * at-*eventually*, so a client that registers and lists its collections in the
 * next breath would otherwise see an empty page. It also backfills every
 * account created before this prompt shipped, with no migration.
 *
 * Both are safe because the insert is `ON CONFLICT DO NOTHING` against
 * `collections_owner_default_key` — no `SELECT` first, so there is no window
 * between a check and a write for a redelivery to race into. That partial
 * unique index is the actual guarantee; this file just uses it.
 *
 * ## The handler lets failures out
 *
 * A throw leaves the message unacknowledged and therefore redelivered, which is
 * what the consumer's dead-letter path is for. Swallowing it would cost an
 * account with no Wishlist and nothing recording that it happened — and unlike
 * a stale search document, nothing later repairs it except a person noticing.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { CollectionService } from './collection.service.js';

@Injectable()
export class CollectionDefaultsService {
  private readonly logger = new Logger(CollectionDefaultsService.name);

  constructor(private readonly collections: CollectionService) {}

  /**
   * `user.registered` → the two default collections.
   *
   * The account id comes from `envelope.subject.id` rather than from the
   * payload: the subject of a registration event *is* the account, which is
   * what a subject means, and reading it there means a payload gaining a field
   * cannot break this handler.
   */
  @OnDomainEvent('user.registered')
  async onUserRegistered(envelope: DomainEventEnvelope): Promise<void> {
    const userId = envelope.subject.id;

    const created = await this.collections.ensureDefaults(userId);
    // Zero is the ordinary answer on a redelivery and is not a problem, so it
    // is logged at debug rather than as a warning somebody would learn to skip.
    this.logger.debug(
      created === 0
        ? `default collections already existed for ${userId}`
        : `created ${created} default collections for ${userId}`,
    );
  }
}
