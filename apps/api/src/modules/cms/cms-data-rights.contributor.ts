/**
 * `AUTH-6` for the CMS (P90 · `CMS-1`). The one row here about a person is a
 * **legal acceptance** — which account agreed to which version, when, in
 * which language, from which platform.
 *
 * - **Export**: every acceptance, so an account can show what it agreed to.
 * - **Erase**: deleted. An acceptance with no account behind it proves nothing
 *   about anybody, and keeping one would keep the fact that a now-erased
 *   account existed (PRD §12 q727).
 *
 * The documents themselves are the platform's words, not the account's, and
 * `published_by`/`updated_by` name staff exactly as `admin_audit` does.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { CmsStore } from './cms.store.js';

@Injectable()
export class CmsDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: CmsStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'legal_acceptances',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const removed = await this.store.eraseAcceptancesOf(userId);
    return { removed: { legal_acceptances: removed }, retained: {} };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.acceptancesOf(userId);
    return {
      legalAcceptances: rows.map((row) => ({
        kind: row.kind,
        version: row.version,
        locale: row.locale,
        platform: row.platform,
        acceptedAt: row.acceptedAt.toISOString(),
      })),
    };
  }
}
