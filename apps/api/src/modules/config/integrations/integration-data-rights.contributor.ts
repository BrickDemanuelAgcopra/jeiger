/**
 * `AUTH-6` for the provider registry: `integration_providers.updated_by` names
 * the administrator who last edited a row. The row is the platform's, so
 * erasure forgets the editor and keeps the row (the P91a posture); the export
 * lists the providers the person last edited. `integration_errors` names
 * nobody.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { IntegrationStore } from './integration.store.js';

@Injectable()
export class IntegrationDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: IntegrationStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'integrations',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const detached = await this.store.detachEditor(userId);
    return { removed: {}, retained: { integration_provider_editor_references: detached } };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    return { providersLastEditedByYou: await this.store.editedBy(userId) };
  }
}
