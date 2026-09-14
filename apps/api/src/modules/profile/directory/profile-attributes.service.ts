/**
 * `PROFILE_ATTRIBUTES`, implemented — one query over `profile_field_values`
 * joined to the catalogue by key, like `ProfileAgeService`.
 *
 * **Visibility is filtered in SQL** (`visibility = 'public'`) for the batch, so
 * a non-public answer never leaves the database for this purpose.
 *
 * **It does not fail**, for the reason `ProfileNamesService` gives: insights
 * are advisory, and an unreachable database answers with an empty map (every
 * distribution then withholds itself under the cohort rule), logged.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { ageInYears, BIRTHDATE_FIELD_KEY } from '../age/profile-age.service.js';
import type { ProfileAttributeLookup, PublicProfileAttributes } from './profile-attributes.port.js';

const GENDER_FIELD_KEY = 'gender';
const INTERESTS_FIELD_KEY = 'interests';
const KEYS = [BIRTHDATE_FIELD_KEY, GENDER_FIELD_KEY, INTERESTS_FIELD_KEY];

interface AnswerRow {
  readonly user_id: string;
  readonly key: string;
  readonly value: unknown;
}

@Injectable()
export class ProfileAttributesService implements ProfileAttributeLookup {
  private readonly logger = new Logger(ProfileAttributesService.name);

  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async publicAttributesOf(
    userIds: readonly string[],
    now: Date = new Date(),
  ): Promise<ReadonlyMap<string, PublicProfileAttributes>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Map();

    let rows: AnswerRow[];
    try {
      rows = await this.dataSource.query<AnswerRow[]>(
        `SELECT v.user_id, f.key, v.value_json AS value
           FROM profile_field_values v
           JOIN profile_fields f ON f.id = v.field_id
          WHERE v.user_id = ANY($1::uuid[])
            AND f.key = ANY($2::text[])
            AND v.visibility = 'public'`,
        [distinct, KEYS],
      );
    } catch (error) {
      this.logger.warn(
        `could not read public attributes for ${distinct.length} account(s): ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return new Map();
    }
    return collect(rows, now);
  }

  async ownInterestsOf(userId: string): Promise<readonly string[]> {
    try {
      const rows = await this.dataSource.query<{ value: unknown }[]>(
        `SELECT v.value_json AS value
           FROM profile_field_values v
           JOIN profile_fields f ON f.id = v.field_id
          WHERE v.user_id = $1 AND f.key = $2`,
        [userId, INTERESTS_FIELD_KEY],
      );
      return stringsOf(rows[0]?.value);
    } catch (error) {
      this.logger.warn(
        `could not read interests for ${userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return [];
    }
  }
}

/** Fold one row per answer into one record per account. Exported for the unit test. */
export function collect(
  rows: readonly AnswerRow[],
  now: Date,
): ReadonlyMap<string, PublicProfileAttributes> {
  const byUser = new Map<string, { ageYears?: number; gender?: string; interests: string[] }>();
  for (const row of rows) {
    const entry = byUser.get(row.user_id) ?? { interests: [] };
    if (row.key === BIRTHDATE_FIELD_KEY && typeof row.value === 'string') {
      const age = ageInYears(row.value, now);
      if (age !== undefined) entry.ageYears = age;
    } else if (row.key === GENDER_FIELD_KEY && typeof row.value === 'string') {
      entry.gender = row.value;
    } else if (row.key === INTERESTS_FIELD_KEY) {
      entry.interests = [...stringsOf(row.value)];
    }
    byUser.set(row.user_id, entry);
  }
  return byUser;
}

function stringsOf(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
