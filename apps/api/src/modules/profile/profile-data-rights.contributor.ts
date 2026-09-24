/**
 * What the `profile` module erases and exports for one person (`AUTH-6`).
 *
 * Five tables now — `profiles`, `profile_field_values`, `user_badges`,
 * `profile_travel` and `profile_recommendations` — and the file is still
 * short, which is what the registry is for: `ErasureService` and the export
 * builder both live in `modules/identity` and neither of them has changed to
 * accommodate any of this.
 *
 * **The erasure is explicit even though both child tables cascade.** The
 * foreign keys are `ON DELETE CASCADE` from `profiles`, and `profiles` cascades
 * from `users` — but `ErasureService` deletes the `users` row *last*, precisely
 * so a failure elsewhere leaves the account findable, and relying on a cascade
 * that only fires at the end would make this module's data the one thing that
 * survives a partial erasure. Counting the children before deleting the parent
 * is also what lets the receipt report three numbers rather than one.
 *
 * **The export carries answers, not the catalogue.** A subject asking what the
 * platform holds about them wants what they said, keyed by the field key they
 * said it under; the thirty catalogue rows are public
 * (`GET /profile-fields`) and are not personal data.
 *
 * **A revoked badge is exported.** It is a fact the platform still holds, and
 * an export that omitted it would be an incomplete answer to the only question
 * the export exists to answer.
 *
 * **`PROF-6`'s links are erased in all three roles and exported in one.**
 * Erasure removes every `profile_recommendations` row where the account is the
 * sender, the subject or whoever accepted — deleted rather than detached,
 * because `accepted_at` and `accepted_by` are paired by a CHECK and nulling
 * one would make a spent link unspent again (P87c found that the hard way on
 * `event_dating_codes`). The export carries only the links this account
 * *sent*: one somebody else minted about them is a third party's act they were
 * never told about, and listing it would disclose it.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { ProfileExportSectionSchema, type ProfileExportSection } from '@jeiger/contracts';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { Profile } from './entities/profile.entity.js';
import { ProfileFieldValueRow } from './entities/profile-field-value.entity.js';
import { ProfileFieldRow } from './entities/profile-field.entity.js';
import { UserBadgeRow } from './entities/user-badge.entity.js';
import { ProfileRecommendationStore } from './recommend/profile-recommendation.store.js';
import { ProfileTravelRow } from './travel/profile-travel.entity.js';

@Injectable()
export class ProfileDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly registry: DataRightsRegistry,
    private readonly recommendations: ProfileRecommendationStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'profile',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  private async erase(userId: string): Promise<ErasureOutcome> {
    // Children first, parent last — the same order `ErasureService` applies to
    // the stores as a whole, and for the same reason: a failure halfway leaves
    // rows that are still reachable rather than orphans nothing can find.
    const values = await this.dataSource.getRepository(ProfileFieldValueRow).delete({ userId });
    const travel = await this.dataSource.getRepository(ProfileTravelRow).delete({ userId });
    const badges = await this.dataSource.getRepository(UserBadgeRow).delete({ userId });
    const recommendations = await this.recommendations.eraseFor(userId);
    const profiles = await this.dataSource.getRepository(Profile).delete({ userId });

    return {
      removed: {
        profile_field_values: values.affected ?? 0,
        user_badges: badges.affected ?? 0,
        profile_travel: travel.affected ?? 0,
        profile_recommendations: recommendations,
        profiles: profiles.affected ?? 0,
      },
    };
  }

  /** `null` only when this module holds nothing at all about the account. */
  private async exportFor(userId: string): Promise<ProfileExportSection> {
    const profile = await this.dataSource.getRepository(Profile).findOne({ where: { userId } });
    const recommendations = await this.recommendations.exportFor(userId);
    /*
     * An account that never wrote a profile has no row — but it may still have
     * sent a link, because minting one needs no profile of your own. So the
     * section is `null` only when there is genuinely nothing here.
     */
    if (profile === null && recommendations.length === 0) {
      return ProfileExportSectionSchema.parse(null);
    }
    if (profile === null) {
      return ProfileExportSectionSchema.parse({
        ...emptyProfileExport(),
        recommendations,
      });
    }

    const values = await this.dataSource
      .getRepository(ProfileFieldValueRow)
      .createQueryBuilder('value')
      .innerJoin(ProfileFieldRow, 'field', 'field.id = value.field_id')
      .where('value.user_id = :userId', { userId })
      .orderBy('field.key', 'ASC')
      .select([
        'field.key AS field_key',
        'value.value_json AS value_json',
        'value.visibility AS visibility',
        'value.updated_at AS updated_at',
      ])
      .getRawMany<{
        field_key: string;
        value_json: unknown;
        visibility: string;
        updated_at: Date;
      }>();

    const badges = await this.dataSource
      .getRepository(UserBadgeRow)
      .find({ where: { userId }, order: { grantedAt: 'ASC' } });
    const travel = await this.dataSource
      .getRepository(ProfileTravelRow)
      .findOne({ where: { userId } });

    return ProfileExportSectionSchema.parse({
      datingEnabled: profile.datingEnabled,
      datingChangedAt: profile.datingChangedAt?.toISOString() ?? null,
      displayName: profile.displayName,
      bio: profile.bio,
      homeLocationId: profile.homeLocationId,
      language: profile.language,
      completionPct: profile.completionPct,
      privacy: profile.privacy,
      spotifyConnectedAt: profile.spotifyConnectedAt?.toISOString() ?? null,
      fields: values.map((row) => ({
        fieldKey: row.field_key,
        value: row.value_json,
        visibility: row.visibility,
        updatedAt: new Date(row.updated_at).toISOString(),
      })),
      badges: badges.map((row) => ({
        badgeKey: row.badgeKey,
        status: row.status,
        reason: row.reason,
        grantedAt: row.grantedAt.toISOString(),
        revokedAt: row.revokedAt?.toISOString() ?? null,
      })),
      travel:
        travel === null
          ? null
          : { locationId: travel.locationId, startedAt: travel.startedAt.toISOString() },
      recommendations,
    });
  }
}

/** The shape of "no profile row", so a links-only export is still well formed. */
function emptyProfileExport(): Record<string, unknown> {
  return {
    datingEnabled: false,
    datingChangedAt: null,
    displayName: null,
    bio: null,
    homeLocationId: null,
    language: null,
    completionPct: 0,
    privacy: null,
    spotifyConnectedAt: null,
    fields: [],
    badges: [],
    travel: null,
  };
}
