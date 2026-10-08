/**
 * `AUTH-6` erasure and export for SDK licensing's tables (TASK-107c).
 *
 * Nothing here is *about* a person: a licence is JEIGER's contract with a
 * partner, a key belongs to the licence, and usage counts calls, not callers.
 * A person appears only as the **actor** who issued or changed a licence, or
 * minted or revoked a key. So erasure detaches them (`created_by`,
 * `updated_by`, `revoked_by` → `NULL`) and keeps every row — the licensee's
 * colleagues keep their keys (ADR-026's "released, not deleted") — and the
 * export lists what they did. The public API's posture.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { SdkStore } from './sdk.store.js';

@Injectable()
export class SdkDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: SdkStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'sdk_licensing',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detachActor(userId);
    return { removed: {}, retained: { sdk_actor_references: detached } };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.actorRowsOf(userId);
    return {
      licencesYouIssuedOrChanged: rows.licences.map((row) => ({
        id: row.id,
        partnerId: row.partnerId,
        name: row.name,
        issuedByYou: row.createdBy === userId,
        lastChangedByYou: row.updatedBy === userId,
        createdAt: row.createdAt.toISOString(),
      })),
      keys: rows.keys.map((row) => ({
        id: row.id,
        licenceId: row.licenceId,
        name: row.name,
        mintedByYou: row.createdBy === userId,
        revokedByYou: row.revokedBy === userId,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
      })),
    };
  }
}
