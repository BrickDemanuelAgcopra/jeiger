/**
 * `AUTH-6` erasure and export for the public API's tables.
 *
 * Nothing here is *about* a person: an application, a key and a client belong to
 * a business, and usage counts calls, not callers. A person appears only as the
 * **actor** who created, revoked or last edited something. So erasure detaches
 * them (`created_by`, `revoked_by`, `updated_by` → `NULL`) and keeps every row —
 * the colleagues still running the integration keep their keys (ADR-026's
 * "released, not deleted") — and the export lists what they did.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { PublicApiStore } from './public-api.store.js';

@Injectable()
export class PublicApiDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: PublicApiStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'public_api',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detachActor(userId);
    return { removed: {}, retained: { public_api_actor_references: detached } };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.actorRowsOf(userId);
    return {
      applicationsCreated: rows.applications.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        name: row.name,
        createdAt: row.createdAt.toISOString(),
      })),
      keys: rows.keys.map((row) => ({
        id: row.id,
        applicationId: row.applicationId,
        name: row.name,
        createdByYou: row.createdBy === userId,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
      })),
      oauthClients: rows.clients.map((row) => ({
        id: row.id,
        applicationId: row.applicationId,
        name: row.name,
        createdByYou: row.createdBy === userId,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
      })),
    };
  }
}
