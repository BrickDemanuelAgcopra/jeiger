/* oxlint-disable no-await-in-loop -- locations are resolved one distinct id at a time and
   memoised; a fan-out over every player would ask geo the same few questions in parallel. */
/** `LEADERBOARD_PROFILES`, answered from `profiles` and the registry. See the port. */

import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';

import { LocationNotFoundError, LocationService } from '../../geo/locations/location.service.js';
import { Profile } from '../entities/profile.entity.js';
import type { LeaderboardProfilesPort } from './leaderboard-profiles.port.js';
import { LeaderboardVisibilityRegistry } from './leaderboard-visibility.registry.js';
import { ProfilePrivacyService } from './profile-privacy.service.js';

@Injectable()
export class LeaderboardProfilesService implements LeaderboardProfilesPort {
  private readonly logger = new Logger(LeaderboardProfilesService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly privacy: ProfilePrivacyService,
    private readonly registry: LeaderboardVisibilityRegistry,
    private readonly locations: LocationService,
  ) {}

  async hiddenAmong(userIds: readonly string[]): Promise<ReadonlySet<string>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Set();

    // Only a decision hides. An account with no profile row yet (nothing has
    // been edited) has made none: it is listed under the name fallback, which
    // names nobody, and told "not on this board yet" rather than "you chose".
    const hidden = new Set<string>();
    const rows = await this.dataSource.getRepository(Profile).find({
      where: { userId: In(distinct) },
      select: { userId: true, privacy: true },
    });
    for (const row of rows) {
      if (this.privacy.settingsOf(row.privacy).hideFromLeaderboard) hidden.add(row.userId);
    }
    for (const id of await this.registry.hiddenAmong(distinct)) hidden.add(id);
    return hidden;
  }

  async regionsOf(userIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Map();

    const rows = await this.dataSource.getRepository(Profile).find({
      where: { userId: In(distinct) },
      select: { userId: true, homeLocationId: true },
    });

    const countryByLocation = new Map<string, string | null>();
    const regions = new Map<string, string>();
    for (const row of rows) {
      if (row.homeLocationId === null) continue;
      let country = countryByLocation.get(row.homeLocationId);
      if (country === undefined) {
        country = await this.countryOf(row.homeLocationId);
        countryByLocation.set(row.homeLocationId, country);
      }
      if (country !== null) regions.set(row.userId, country);
    }
    return regions;
  }

  /** The ISO country above a location, or `null` when it has none (or is gone). */
  private async countryOf(locationId: string): Promise<string | null> {
    try {
      const path = await this.locations.ancestors(locationId);
      const code = path.find((node) => node.kind === 'country')?.code;
      return code === null || code === undefined ? null : code.toUpperCase();
    } catch (error) {
      if (!(error instanceof LocationNotFoundError)) {
        this.logger.warn(
          `could not resolve the country of location ${locationId}: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
      return null;
    }
  }
}
