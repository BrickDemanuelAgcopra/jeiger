/**
 * What experiments erase and export for one person (`AUTH-6`, `FLAG-1`;
 * TASK-105a).
 *
 * One table names a person — `experiment_exposures`: which arm they were in,
 * when they were shown it and whether they converted. **Deleted, not
 * detached**: a row with no person is one exposure nobody can be, and an
 * experiment's counts are allowed to lose a person who leaves (a concluded
 * experiment's decision is recorded in its `winner` and the audit log, not
 * re-derived). The `experiments` rows themselves name administrators only.
 *
 * Idempotent: a redelivered erasure finds nothing and reports zero.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { ExperimentsStore } from './experiments.store.js';

@Injectable()
export class ExperimentsDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly store: ExperimentsStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'experiments',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return { removed: { experiment_exposures: await this.store.eraseExposures(userId) } };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const rows = await this.store.exposuresOf(userId);
    return {
      exposures: rows.map((row) => ({
        experiment: row.experimentKey,
        variant: row.variant,
        firstExposedAt: row.firstExposedAt.toISOString(),
        lastExposedAt: row.lastExposedAt.toISOString(),
        convertedAt: row.convertedAt?.toISOString() ?? null,
      })),
    };
  }
}
