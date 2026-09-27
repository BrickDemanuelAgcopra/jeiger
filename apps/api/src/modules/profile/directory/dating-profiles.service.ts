/**
 * `DATING_PROFILES`, implemented — three batched queries and one geo lookup
 * per distinct location. See the port for what is deliberately absent.
 *
 * **Visibility is filtered in SQL** for the batch, as `ProfileAttributesService`
 * does: a non-public answer to anything but the two filter inputs never leaves
 * the database for this purpose. Only **filterable, active** fields are read —
 * a prompt answer has no clause in any query and would only be a copy of
 * personal text in the search cluster.
 */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  MATCH_RULE_INPUT_FIELD_KEYS,
  PEOPLE_FILTER_INPUT_FIELD_KEYS,
  PEOPLE_VERIFIED_BADGE_KEYS,
  type ProfileFieldType,
} from '@jeiger/contracts';

import { LocationNotFoundError, LocationService } from '../../geo/locations/location.service.js';
import { TravelCatalogService } from '../../geo/travel/travel-catalog.service.js';
import { ageInYears, BIRTHDATE_FIELD_KEY } from '../age/profile-age.service.js';
import { DateModeVerificationRule } from '../mode/date-mode-verification.rule.js';
import type {
  DatingProfileAnswer,
  DatingProfileFacts,
  DatingProfiles,
  MatchProfileFacts,
  ViewerDatingFacts,
  ViewerPlace,
} from './dating-profiles.port.js';

const GENDER_FIELD_KEY = 'gender';
const ORIENTATION_FIELD_KEY = 'orientation';
const OPENING_MOVES_FIELD_KEY = 'opening_moves';
const SEEKING_FIELD_KEY = 'who_i_want_to_date';
const INTERESTS_FIELD_KEY = 'interests';
const LANGUAGES_FIELD_KEY = 'languages';
const VIEWER_KEYS = [
  BIRTHDATE_FIELD_KEY,
  GENDER_FIELD_KEY,
  SEEKING_FIELD_KEY,
  INTERESTS_FIELD_KEY,
  LANGUAGES_FIELD_KEY,
];

/** One `profiles ⋈ locations` row. Exported for the unit test's fixtures. */
export interface ProfileFactRow {
  readonly user_id: string;
  readonly display_name: string | null;
  readonly dating_enabled: boolean;
  readonly created_at: Date | string;
  readonly updated_at: Date | string;
  readonly home_location_id: string | null;
  readonly lat: number | string | null;
  readonly lon: number | string | null;
  /**
   * P70 · `GEO-3`. The Travel Mode destination's centroid, filled in by the
   * service (never by SQL) when the dater travels to a city the catalogue
   * still offers. Wins over home for the dating location; never for the
   * country, because the rules that apply to a person are where they are.
   */
  readonly travel?: { readonly lat: number; readonly lon: number; readonly locationId: string };
}

export interface AnswerFactRow {
  readonly user_id: string;
  readonly key: string;
  readonly type: ProfileFieldType;
  readonly value: unknown;
}

export interface BadgeFactRow {
  readonly user_id: string;
}

@Injectable()
export class DatingProfilesService implements DatingProfiles {
  private readonly logger = new Logger(DatingProfilesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly locations: LocationService,
    private readonly catalog: TravelCatalogService,
    private readonly verification: DateModeVerificationRule,
  ) {}

  async candidateFactsOf(
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, DatingProfileFacts>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Map();

    const [profiles, answers, badges] = await Promise.all([
      this.profileRows(distinct),
      this.dataSource.query<AnswerFactRow[]>(
        `SELECT v.user_id, f.key, f.type, v.value_json AS value
           FROM profile_field_values v
           JOIN profile_fields f ON f.id = v.field_id
          WHERE v.user_id = ANY($1::uuid[])
            AND f.status = 'active'
            AND f.filterable
            AND (v.visibility = 'public' OR f.key = ANY($2::text[]))`,
        [distinct, [...PEOPLE_FILTER_INPUT_FIELD_KEYS]],
      ),
      this.dataSource.query<BadgeFactRow[]>(
        `SELECT DISTINCT user_id
           FROM user_badges
          WHERE user_id = ANY($1::uuid[])
            AND badge_key = ANY($2::text[])
            AND status = 'active'`,
        [distinct, [...PEOPLE_VERIFIED_BADGE_KEYS]],
      ),
    ]);

    const countries = await this.countriesOf(
      profiles.map((row) => row.home_location_id).filter((id): id is string => id !== null),
    );

    return collectFacts(profiles, answers, badges, countries);
  }

  async viewerFactsOf(
    userId: string,
    now: Date = new Date(),
    place?: ViewerPlace,
  ): Promise<ViewerDatingFacts | null> {
    const [profiles, answers] = await Promise.all([
      this.profileRows([userId]),
      this.dataSource.query<AnswerFactRow[]>(
        `SELECT v.user_id, f.key, f.type, v.value_json AS value
           FROM profile_field_values v
           JOIN profile_fields f ON f.id = v.field_id
          WHERE v.user_id = $1
            AND f.status = 'active'
            AND f.key = ANY($2::text[])`,
        [userId, VIEWER_KEYS],
      ),
    ]);
    const profile = profiles[0];
    if (profile === undefined) return null;

    const countries =
      profile.home_location_id === null
        ? new Map<string, string | null>()
        : await this.countriesOf([profile.home_location_id]);

    const facts = collectViewer(profile, answers, countries, now);
    // P75: the region's mandatory verification, asked where the request is.
    if (
      place !== undefined &&
      facts.datingEnabled &&
      (await this.verification.blocks(userId, {
        ...(place.country === undefined ? {} : { country: place.country }),
        ...(place.city === undefined ? {} : { city: place.city }),
      }))
    ) {
      return { ...facts, datingEnabled: false, requires: 'photo_verification' };
    }
    return facts;
  }

  /**
   * P67. The rule inputs whatever their visibility — see the port. One
   * statement over the three keys, no visibility clause, and the profile rows
   * for Date Mode and the country.
   */
  async matchFactsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, MatchProfileFacts>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Map();

    const [profiles, answers] = await Promise.all([
      this.profileRows(distinct),
      this.dataSource.query<AnswerFactRow[]>(
        `SELECT v.user_id, f.key, f.type, v.value_json AS value
           FROM profile_field_values v
           JOIN profile_fields f ON f.id = v.field_id
          WHERE v.user_id = ANY($1::uuid[])
            AND f.status = 'active'
            AND f.key = ANY($2::text[])`,
        [distinct, [...MATCH_RULE_INPUT_FIELD_KEYS]],
      ),
    ]);
    const countries = await this.countriesOf(
      profiles.map((row) => row.home_location_id).filter((id): id is string => id !== null),
    );
    return collectMatchFacts(profiles, answers, countries);
  }

  async scanDatingEnabled(cursor: string | null, size: number): Promise<readonly string[]> {
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT user_id
         FROM profiles
        WHERE dating_enabled
          AND ($1::uuid IS NULL OR user_id > $1::uuid)
        ORDER BY user_id ASC
        LIMIT $2`,
      [cursor, size],
    );
    return rows.map((row) => row.user_id);
  }

  private async profileRows(userIds: readonly string[]): Promise<ProfileFactRow[]> {
    const rows = await this.dataSource.query<
      (ProfileFactRow & { travel_location_id: string | null })[]
    >(
      `SELECT p.user_id, p.display_name, p.dating_enabled, p.created_at, p.updated_at,
              p.home_location_id,
              ST_Y(l.centroid) AS lat, ST_X(l.centroid) AS lon,
              t.location_id AS travel_location_id
         FROM profiles p
         LEFT JOIN locations l ON l.id = p.home_location_id
         LEFT JOIN profile_travel t ON t.user_id = p.user_id
        WHERE p.user_id = ANY($1::uuid[])`,
      [userIds],
    );
    return this.placeTravellers(rows);
  }

  /**
   * P70 · `GEO-3`. Put each traveller at their destination's centroid, asked of
   * geo's catalogue once per distinct city in the batch. A city the catalogue
   * no longer offers, or one with no centroid, leaves the dater at home — the
   * migration's "reads as not travelling, never as a dangling pin".
   */
  private async placeTravellers(
    rows: readonly (ProfileFactRow & { travel_location_id: string | null })[],
  ): Promise<ProfileFactRow[]> {
    const destinations = new Map<string, { lat: number; lon: number } | null>();
    const travelIds = rows
      .map((row) => row.travel_location_id)
      .filter((id): id is string => typeof id === 'string');
    for (const id of new Set(travelIds)) {
      // oxlint-disable-next-line no-await-in-loop -- a handful of cities per batch, each cached by geo.
      const city = await this.catalog.offered(id);
      destinations.set(
        id,
        city?.centroid == null
          ? null
          : { lat: city.centroid.latitude, lon: city.centroid.longitude },
      );
    }
    return rows.map(({ travel_location_id: travelId, ...row }) => {
      if (typeof travelId !== 'string') return row;
      const point = destinations.get(travelId) ?? null;
      return point === null ? row : { ...row, travel: { ...point, locationId: travelId } };
    });
  }

  /** ISO country per distinct location, `null` where the hierarchy has none. */
  private async countriesOf(
    locationIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> {
    const countries = new Map<string, string | null>();
    for (const id of new Set(locationIds)) {
      // Sequential and cached per batch: the number of distinct locations in a
      // page is small, and `ancestors` reads through the geo module's own cache.
      // oxlint-disable-next-line no-await-in-loop
      countries.set(id, await this.countryOf(id));
    }
    return countries;
  }

  private async countryOf(locationId: string): Promise<string | null> {
    try {
      const path = await this.locations.ancestors(locationId);
      const code = path.find((node) => node.kind === 'country')?.code;
      return code === null || code === undefined ? null : code.toUpperCase();
    } catch (error) {
      if (error instanceof LocationNotFoundError) return null;
      this.logger.warn(
        `could not resolve the country of location ${locationId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      throw error;
    }
  }
}

/** Fold the three row sets into one record per account. Exported for the unit test. */
export function collectFacts(
  profiles: readonly ProfileFactRow[],
  answers: readonly AnswerFactRow[],
  badges: readonly BadgeFactRow[],
  countries: ReadonlyMap<string, string | null>,
): Map<string, DatingProfileFacts> {
  const answersByUser = new Map<string, DatingProfileAnswer[]>();
  for (const row of answers) {
    const list = answersByUser.get(row.user_id) ?? [];
    list.push({ key: row.key, type: row.type, value: row.value });
    answersByUser.set(row.user_id, list);
  }
  const verified = new Set(badges.map((row) => row.user_id));

  const facts = new Map<string, DatingProfileFacts>();
  for (const row of profiles) {
    facts.set(row.user_id, {
      userId: row.user_id,
      displayName: row.display_name,
      datingEnabled: row.dating_enabled,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAtMs: new Date(row.updated_at).getTime(),
      location: pointOf(row),
      country: row.home_location_id === null ? null : (countries.get(row.home_location_id) ?? null),
      answers: answersByUser.get(row.user_id) ?? [],
      verified: verified.has(row.user_id),
    });
  }
  return facts;
}

/** Exported for the unit test. */
export function collectViewer(
  profile: ProfileFactRow,
  answers: readonly AnswerFactRow[],
  countries: ReadonlyMap<string, string | null>,
  now: Date,
): ViewerDatingFacts {
  let ageYears: number | undefined;
  let gender: string | undefined;
  let seeking: readonly string[] = [];
  let interests: readonly string[] = [];
  let languages: readonly string[] = [];
  for (const row of answers) {
    if (row.key === BIRTHDATE_FIELD_KEY && typeof row.value === 'string') {
      ageYears = ageInYears(row.value, now);
    } else if (row.key === GENDER_FIELD_KEY && typeof row.value === 'string') {
      gender = row.value;
    } else if (row.key === SEEKING_FIELD_KEY) {
      seeking = stringsOf(row.value);
    } else if (row.key === INTERESTS_FIELD_KEY) {
      interests = stringsOf(row.value);
    } else if (row.key === LANGUAGES_FIELD_KEY) {
      languages = stringsOf(row.value);
    }
  }
  const point = pointOf(profile);
  return {
    userId: profile.user_id,
    datingEnabled: profile.dating_enabled,
    ageYears,
    gender,
    seeking,
    interests,
    languages,
    location: point === null ? null : { lat: point.lat, lon: point.lon },
    country:
      profile.home_location_id === null ? null : (countries.get(profile.home_location_id) ?? null),
  };
}

export function collectMatchFacts(
  profiles: readonly ProfileFactRow[],
  answers: readonly AnswerFactRow[],
  countries: ReadonlyMap<string, string | null>,
): Map<string, MatchProfileFacts> {
  const byUser = new Map<
    string,
    { gender: string | undefined; orientations: readonly string[]; openingMoves: number }
  >();
  for (const row of answers) {
    const current = byUser.get(row.user_id) ?? {
      gender: undefined,
      orientations: [],
      openingMoves: 0,
    };
    if (row.key === GENDER_FIELD_KEY && typeof row.value === 'string') {
      current.gender = row.value;
    } else if (row.key === ORIENTATION_FIELD_KEY) {
      current.orientations = stringsOf(row.value);
    } else if (row.key === OPENING_MOVES_FIELD_KEY && Array.isArray(row.value)) {
      current.openingMoves = row.value.length;
    }
    byUser.set(row.user_id, current);
  }

  const facts = new Map<string, MatchProfileFacts>();
  for (const row of profiles) {
    const answered = byUser.get(row.user_id);
    facts.set(row.user_id, {
      userId: row.user_id,
      datingEnabled: row.dating_enabled,
      gender: answered?.gender,
      orientations: answered?.orientations ?? [],
      openingMoves: answered?.openingMoves ?? 0,
      country: row.home_location_id === null ? null : (countries.get(row.home_location_id) ?? null),
    });
  }
  return facts;
}

function pointOf(row: ProfileFactRow): { lat: number; lon: number; locationId: string } | null {
  if (row.travel !== undefined) return row.travel;
  if (row.home_location_id === null || row.lat === null || row.lon === null) return null;
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon, locationId: row.home_location_id };
}

function stringsOf(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}
