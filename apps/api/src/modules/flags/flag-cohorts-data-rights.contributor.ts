/**
 * `AUTH-6` for the one place a flag names a person: `targeting.cohort`
 * (P105b · ADR-161 §4).
 *
 * A `beta` flag's cohort is a list of user ids — Bee's invite list is one —
 * and nothing removed an erased account from it before P105b, so an invite
 * outlived the person invited. Erasure takes the id out of every cohort it
 * is in (an audited write by nobody); the export says which flags list them.
 * `FlagsModule` is in `api-worker`, where erasure runs.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { FlagsService } from './flags.service.js';

@Injectable()
export class FlagCohortsDataRightsContributor implements OnModuleInit {
  constructor(
    private readonly registry: DataRightsRegistry,
    private readonly flags: FlagsService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'flag_cohorts',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    return { removed: { feature_flag_cohorts: await this.flags.removeFromCohorts(userId) } };
  }

  private async exportFor(userId: string): Promise<Record<string, unknown>> {
    const listed: string[] = [];
    for (const [key, row] of await this.flags.allRows()) {
      if ((row.targeting.cohort ?? []).includes(userId)) listed.push(key);
    }
    return { cohorts: listed };
  }
}
