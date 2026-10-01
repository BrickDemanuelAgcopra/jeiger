/**
 * `AUTH-6` erasure and export for the public API's tables.
 *
 * Nothing here is *about* a person: an application, a key and a client belong to
 * a business, and usage counts calls, not callers. A person appears only as the
 * **actor** who created, revoked or last edited something. So erasure detaches
 * them (`created_by`, `revoked_by`, `updated_by` → `NULL`) and keeps every row —
 * the colleagues still running the integration keep their keys (ADR-026's
 * "released, not deleted") — and the export lists what they did.
 *
 * P91b adds the one place a person is more than an actor: the **billing
 * member** whose card pays. Erasure makes the business choose another
 * (`api_billing_accounts.billing_user_id` → `NULL`, so the next invoice fails as
 * `no_billing_member` rather than charging a card that is gone) and detaches the
 * payer from past invoices, which keep their figures — they are the business's
 * records, and the ledger row that paid one is commerce's to keep.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { ApiBillingStore } from './billing/api-billing.store.js';
import { PublicApiStore } from './public-api.store.js';

@Injectable()
export class PublicApiDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: PublicApiStore,
    private readonly billing: ApiBillingStore,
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
    const payer = await this.billing.detachPayer(userId);
    return {
      removed: {},
      retained: { public_api_actor_references: detached, public_api_payer_references: payer },
    };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const [rows, billing] = await Promise.all([
      this.store.actorRowsOf(userId),
      this.billing.billingRowsOf(userId),
    ]);
    return {
      billingMemberOf: billing.accounts.map((row) => ({
        businessId: row.businessId,
        networkId: row.networkId,
        since: row.updatedAt.toISOString(),
      })),
      invoicesChargedToYou: billing.invoices.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        networkId: row.networkId,
        month: row.month,
        amountMinor: row.amountMinor,
        currency: row.currency,
        status: row.status,
      })),
      applicationsCreated: rows.applications.map((row) => ({
        id: row.id,
        businessId: row.businessId,
        networkId: row.networkId,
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
