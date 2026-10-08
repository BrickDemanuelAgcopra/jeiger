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
 *
 * TASK-107d: a person is also a licence's **payer** and a statement's
 * **declarant**. Erasure detaches both (the bills stay — they are the
 * business's — and a licence with no payer fails its next bill until a member
 * takes it over), and the export lists the bills they paid or declared.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { SdkBillingStore } from './billing/sdk-billing.store.js';
import { SdkStore } from './sdk.store.js';

@Injectable()
export class SdkDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: SdkStore,
    private readonly billing: SdkBillingStore,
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
    const billing = await this.billing.detachPerson(userId);
    return {
      removed: {},
      retained: {
        sdk_actor_references: detached,
        sdk_payer_references: billing.licences + billing.invoices,
        sdk_declarant_references: billing.declarations,
      },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.actorRowsOf(userId);
    const bills = await this.billing.billsOf(userId);
    return {
      bills: bills.map((row) => ({
        id: row.id,
        licenceId: row.licenceId,
        kind: row.kind,
        month: row.month,
        currency: row.currency,
        amountMinor: row.amountMinor,
        status: row.status,
        chargedToYou: row.payerUserId === userId,
        declaredByYou: row.declaredBy === userId,
        createdAt: row.createdAt.toISOString(),
      })),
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
