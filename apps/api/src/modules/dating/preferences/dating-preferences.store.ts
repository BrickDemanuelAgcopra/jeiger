/**
 * `dating_preferences`, read and written. The engine and the index
 * contributor both read through here; only `DatingFiltersService` writes.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import {
  DEFAULT_DATING_BASIC_FILTERS,
  type DatingAdvancedFilters,
  type DatingBasicFilters,
} from '@jeiger/contracts';

import { DatingPreferencesRow } from './dating-preferences.entity.js';

export interface DatingPreferences {
  readonly basic: DatingBasicFilters;
  readonly advanced: DatingAdvancedFilters;
}

export const DEFAULT_DATING_PREFERENCES: DatingPreferences = Object.freeze({
  basic: DEFAULT_DATING_BASIC_FILTERS,
  advanced: {},
});

@Injectable()
export class DatingPreferencesStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** The account's preferences, or the defaults when it never saved any. */
  async find(userId: string): Promise<DatingPreferences> {
    const row = await this.dataSource.getRepository(DatingPreferencesRow).findOne({
      where: { userId },
    });
    return row === null ? DEFAULT_DATING_PREFERENCES : toPreferences(row);
  }

  /** Preferences for a batch; an account that never saved any is absent. */
  async findMany(userIds: readonly string[]): Promise<ReadonlyMap<string, DatingPreferences>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Map();
    const rows = await this.dataSource.getRepository(DatingPreferencesRow).find({
      where: { userId: In(distinct) },
    });
    return new Map(rows.map((row) => [row.userId, toPreferences(row)]));
  }

  async saveBasic(userId: string, basic: DatingBasicFilters): Promise<DatingPreferences> {
    const repository = this.dataSource.getRepository(DatingPreferencesRow);
    const existing = await repository.findOne({ where: { userId } });
    const row = repository.create({
      ...(existing ?? { userId, advanced: {} }),
      ageMin: basic.ageMin,
      ageMax: basic.ageMax,
      distanceKm: basic.distanceKm,
      verifiedOnly: basic.verifiedOnly,
      languages: [...basic.languages],
      similarInterests: basic.similarInterests,
      showOthersWhenExhausted: basic.showOthersWhenExhausted,
    });
    return toPreferences(await repository.save(row));
  }

  async saveAdvanced(userId: string, advanced: DatingAdvancedFilters): Promise<DatingPreferences> {
    const repository = this.dataSource.getRepository(DatingPreferencesRow);
    const existing = await repository.findOne({ where: { userId } });
    const row = repository.create({
      ...(existing ?? {
        userId,
        ageMin: null,
        ageMax: null,
        distanceKm: null,
        verifiedOnly: false,
        languages: [],
        similarInterests: false,
        showOthersWhenExhausted: false,
      }),
      advanced,
    });
    return toPreferences(await repository.save(row));
  }
}

export function toPreferences(row: DatingPreferencesRow): DatingPreferences {
  return {
    basic: {
      ageMin: row.ageMin,
      ageMax: row.ageMax,
      distanceKm: row.distanceKm,
      verifiedOnly: row.verifiedOnly,
      languages: row.languages,
      similarInterests: row.similarInterests,
      showOthersWhenExhausted: row.showOthersWhenExhausted,
    },
    advanced: row.advanced,
  };
}
