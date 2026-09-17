/**
 * `AUTH-6` for this module's one table: erase `dating_preferences`, export it.
 * Registered in `onModuleInit`, in every process that imports `DatingModule` —
 * a module absent from `api-worker.module.ts` is a module whose rows survive
 * an erasure, silently.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { DatingPreferencesRow } from './preferences/dating-preferences.entity.js';
import { toPreferences } from './preferences/dating-preferences.store.js';

@Injectable()
export class DatingDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'dating',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    const preferences = await this.dataSource
      .getRepository(DatingPreferencesRow)
      .delete({ userId });
    return { removed: { dating_preferences: preferences.affected ?? 0 } };
  }

  /** The saved filters, or `null` when none were ever saved. */
  private async exportFor(userId: string): Promise<unknown> {
    const row = await this.dataSource.getRepository(DatingPreferencesRow).findOne({
      where: { userId },
    });
    if (row === null) return null;
    return { ...toPreferences(row), updatedAt: row.updatedAt.toISOString() };
  }
}
