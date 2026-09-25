/**
 * `AUTH-6` for organizer broadcasts (P88a).
 *
 * **Erasure** deletes every broadcast the account sent (its own words, frozen
 * with its display name; the recipient rows cascade) and every row saying it
 * received one. The in-app copies in other people's inboxes are theirs, and
 * `NotificationDataRightsContributor` erases an account's own inbox.
 *
 * **Export** returns both: what it sent, and which broadcasts it received and
 * when it opened them. Nothing about the other recipients of either.
 *
 * `BroadcastModule` is in `api-worker.module.ts`, which is what makes this
 * registration reach the erasure sweep.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { BroadcastStore } from './broadcast.store.js';

export interface BroadcastExportSection {
  readonly sent: readonly {
    readonly id: string;
    readonly subjectType: string;
    readonly subjectId: string;
    readonly audience: string;
    readonly title: string;
    readonly body: string;
    readonly sentAt: string;
  }[];
  readonly received: readonly {
    readonly broadcastId: string;
    readonly receivedAt: string;
    readonly openedAt: string | null;
  }[];
}

@Injectable()
export class BroadcastDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: BroadcastStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'broadcasts',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  async erase(userId: string): Promise<ErasureOutcome> {
    const removed = await this.store.transaction(async (manager) =>
      this.store.erase(userId, manager),
    );
    return { removed: { postgres: removed } };
  }

  async exportFor(userId: string): Promise<BroadcastExportSection> {
    const [sent, received] = await Promise.all([
      this.store.sentBy(userId),
      this.store.receivedBy(userId),
    ]);
    return {
      sent: sent.map((row) => ({
        id: row.id,
        subjectType: row.subjectType,
        subjectId: row.subjectId,
        audience: row.audienceKind,
        title: row.title,
        body: row.body,
        sentAt: row.createdAt.toISOString(),
      })),
      received: received.map((row) => ({
        broadcastId: row.broadcastId,
        receivedAt: row.receivedAt.toISOString(),
        openedAt: row.openedAt?.toISOString() ?? null,
      })),
    };
  }
}
