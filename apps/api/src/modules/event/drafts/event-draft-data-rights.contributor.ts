/**
 * What `event_drafts` erases and exports for one person (`AUTH-6`).
 *
 * A draft is unambiguously personal: `created_by` is an account, and the row
 * says which product that account was thinking of running an event from, and
 * when. That is intent, recorded — closer to `product_action_log` than to a
 * business listing — so erasure **deletes** rather than releases, and there is
 * nothing to put under `retained`.
 *
 * ## Converted drafts go too
 *
 * `deleteForUser` does not spare a row whose `converted_event_id` is stamped.
 * The provenance a converted draft carries — which card an event came from —
 * is duplicated on the event itself (`events.created_from_product_id`, PDD
 * §5.2), so removing the draft loses nothing the platform needs and removes a
 * row that names a person. P43 erases the *event* side when it builds it; this
 * contributor has no opinion about events because this prompt creates none.
 *
 * ## Why this module has to be in `api-worker.module.ts`
 *
 * CLAUDE.md states the failure exactly: "a module absent from
 * `api-worker.module.ts` is a module whose rows survive an erasure, silently".
 * `DataRightsRegistry` is built from whatever the *process* instantiated, and
 * the erasure job runs in `api-worker` — so `EventModule` is imported there as
 * well as in `AppModule`, and `test/infra/data-rights.test.ts`'s coverage sweep
 * is what would notice if it stopped being.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { EventDraftStore } from './event-draft.store.js';

/** One pre-filled draft, as an export renders it. */
export interface EventDraftExport {
  readonly id: string;
  readonly type: string;
  readonly fromProductId: string;
  readonly themeProductIds: string[];
  readonly venueBusinessId: string | null;
  readonly createdAt: string;
  readonly convertedEventId: string | null;
}

export interface EventExportSection {
  readonly eventDrafts: EventDraftExport[];
}

@Injectable()
export class EventDraftDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly store: EventDraftStore,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'event',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  /** Idempotent by construction: a second run deletes nothing and reports zero. */
  private async erase(userId: string): Promise<ErasureOutcome> {
    return { removed: { event_drafts: await this.store.deleteForUser(userId) } };
  }

  private async exportFor(userId: string): Promise<EventExportSection> {
    const rows = await this.store.allForUser(userId);

    return {
      eventDrafts: rows.map((row) => ({
        id: row.id,
        type: row.type,
        fromProductId: row.fromProductId,
        themeProductIds: row.themeProductIds,
        venueBusinessId: row.venueBusinessId,
        createdAt: row.createdAt.toISOString(),
        convertedEventId: row.convertedEventId,
      })),
    };
  }
}
