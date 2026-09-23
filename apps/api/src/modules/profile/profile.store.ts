/**
 * The three tables of the profile aggregate, behind one class.
 *
 * `profiles`, `profile_field_values` and `user_badges` are one thing — the
 * badges and the answers cascade from the row and are meaningless without it —
 * so they share a store rather than having three, for the reason `MediaStore`
 * covers `media` and `media_reports` together.
 *
 * Two behaviours are here rather than in a service because they are properties
 * of the table:
 *
 * **The profile row is created lazily, on the first write.** Registration does
 * not create one, because that would mean `identity` writing this table.
 * `INSERT … ON CONFLICT DO NOTHING` on `user_id`, so two concurrent first
 * writes make one row and the loser is a no-op rather than an error. P11
 * established this for the Date Mode toggle and every write here follows it —
 * which matters more now than it did then, because `profile_field_values` has a
 * foreign key onto the row and an answer written before it exists would fail.
 *
 * **`updated_at` moves on every write, including a field-value one.** The
 * profile's own `@UpdateDateColumn` would not fire for a change to a different
 * table, and "when did this profile last change" is the question a CDC
 * consumer and a cache both ask.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager, type ObjectLiteral, type Repository } from 'typeorm';
import type { BadgeKey, ProfileFieldValue, ProfileFieldVisibility } from '@jeiger/contracts';

import { Profile } from './entities/profile.entity.js';
import { ProfileFieldValueRow } from './entities/profile-field-value.entity.js';
import { UserBadgeRow } from './entities/user-badge.entity.js';

/** The columns a profile write may set. Absent means "leave alone". */
export interface ProfileColumnPatch {
  displayName?: string | null;
  bio?: string | null;
  homeLocationId?: string | null;
  language?: string | null;
  privacy?: Profile['privacy'];
  completionPct?: number;
  spotifyConnectedAt?: Date | null;
}

@Injectable()
export class ProfileStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /** `null` for an account that has never written anything. */
  async find(userId: string, manager?: EntityManager): Promise<Profile | null> {
    return this.repository(Profile, manager).findOne({ where: { userId } });
  }

  /**
   * Make sure the row exists, without changing anything if it already does.
   *
   * The precondition of every other write here, and of `profile_field_values`'
   * foreign key.
   */
  async ensure(userId: string, manager?: EntityManager): Promise<void> {
    await this.repository(Profile, manager)
      .createQueryBuilder()
      .insert()
      .into(Profile)
      .values({ userId })
      .orIgnore()
      .execute();
  }

  /** Create the row if needed, apply the patch, and return what is now stored. */
  async upsert(
    userId: string,
    patch: ProfileColumnPatch,
    manager?: EntityManager,
  ): Promise<Profile> {
    await this.ensure(userId, manager);

    const repository = this.repository(Profile, manager);
    // `updated_at` explicitly: `@UpdateDateColumn` fires on a `save`, and this
    // is an `update` with a partial object, which TypeORM does not treat the
    // same way. An empty patch still touches it — a completion recompute that
    // changed nothing is still a write somebody made.
    await repository.update({ userId }, { ...patch, updatedAt: new Date() });

    const row = await repository.findOne({ where: { userId } });
    if (row === null) {
      // The row was created two statements ago and cascades only from `users`.
      // Reaching here means the account was erased mid-request.
      throw new ProfileMissingError(userId);
    }
    return row;
  }

  /* ------------------------------------------------------- field values */

  async values(userId: string, manager?: EntityManager): Promise<ProfileFieldValueRow[]> {
    return this.repository(ProfileFieldValueRow, manager).find({
      where: { userId },
      order: { fieldId: 'ASC' },
    });
  }

  /**
   * Write one answer.
   *
   * An upsert on `(user_id, field_id)` — the primary key — so a re-save is one
   * row and a concurrent double-save resolves rather than conflicting.
   */
  async putValue(
    input: {
      userId: string;
      fieldId: string;
      value: ProfileFieldValue;
      visibility: ProfileFieldVisibility;
    },
    manager?: EntityManager,
  ): Promise<ProfileFieldValueRow> {
    await this.ensure(input.userId, manager);

    const repository = this.repository(ProfileFieldValueRow, manager);
    await repository
      .createQueryBuilder()
      .insert()
      .into(ProfileFieldValueRow)
      .values({ ...input, updatedAt: new Date() })
      .orUpdate(['value_json', 'visibility', 'updated_at'], ['user_id', 'field_id'])
      .execute();

    const row = await repository.findOne({
      where: { userId: input.userId, fieldId: input.fieldId },
    });
    if (row === null) throw new ProfileMissingError(input.userId);
    return row;
  }

  /** Change only who may see an answer, leaving the answer itself alone. */
  async setVisibility(
    userId: string,
    fieldId: string,
    visibility: ProfileFieldVisibility,
    manager?: EntityManager,
  ): Promise<boolean> {
    const result = await this.repository(ProfileFieldValueRow, manager).update(
      { userId, fieldId },
      { visibility, updatedAt: new Date() },
    );
    return (result.affected ?? 0) > 0;
  }

  /** `false` when there was nothing to remove — the caller answers 404. */
  async deleteValue(userId: string, fieldId: string, manager?: EntityManager): Promise<boolean> {
    const result = await this.repository(ProfileFieldValueRow, manager).delete({ userId, fieldId });
    return (result.affected ?? 0) > 0;
  }

  /* ------------------------------------------------------------- badges */

  async badges(userId: string, manager?: EntityManager): Promise<UserBadgeRow[]> {
    return this.repository(UserBadgeRow, manager).find({
      where: { userId },
      order: { grantedAt: 'ASC' },
    });
  }

  async badge(
    userId: string,
    badgeKey: BadgeKey,
    manager?: EntityManager,
  ): Promise<UserBadgeRow | null> {
    return this.repository(UserBadgeRow, manager).findOne({ where: { userId, badgeKey } });
  }

  /**
   * Grant, or re-grant a revoked badge.
   *
   * The upsert clears `revoked_at`/`revoked_by`, which the table's CHECK
   * requires of an `active` row — so a re-grant cannot leave a badge that is
   * held and revoked at once.
   */
  async grantBadge(
    input: { userId: string; badgeKey: BadgeKey; reason: string; grantedBy: string | null },
    manager?: EntityManager,
  ): Promise<UserBadgeRow> {
    await this.ensure(input.userId, manager);

    const repository = this.repository(UserBadgeRow, manager);
    const now = new Date();
    await repository
      .createQueryBuilder()
      .insert()
      .into(UserBadgeRow)
      .values({
        ...input,
        status: 'active',
        grantedAt: now,
        revokedAt: null,
        revokedBy: null,
        updatedAt: now,
      })
      .orUpdate(
        ['status', 'reason', 'granted_by', 'granted_at', 'revoked_at', 'revoked_by', 'updated_at'],
        ['user_id', 'badge_key'],
      )
      .execute();

    const row = await repository.findOne({
      where: { userId: input.userId, badgeKey: input.badgeKey },
    });
    if (row === null) throw new ProfileMissingError(input.userId);
    return row;
  }

  /** `false` when the account does not hold the badge. */
  async revokeBadge(
    userId: string,
    badgeKey: BadgeKey,
    reason: string,
    revokedBy: string | null,
    manager?: EntityManager,
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.repository(UserBadgeRow, manager).update(
      { userId, badgeKey, status: 'active' },
      { status: 'revoked', reason, revokedBy, revokedAt: now, updatedAt: now },
    );
    return (result.affected ?? 0) > 0;
  }

  /**
   * How many accounts hold each badge, and how many once did (P85e).
   *
   * Grouped in the database rather than counted per key, because §16 names ten
   * recognitions and ten round trips to render one table is ten chances for the
   * page to be slower than the question deserves. The catalogue's keys are
   * filled in by the caller — a key nobody holds must still be a row, or the
   * console would show a shorter list every time a badge fell out of use.
   */
  async badgeCounts(): Promise<{ badgeKey: string; status: string; count: number }[]> {
    const rows = await this.repository(UserBadgeRow)
      .createQueryBuilder('badge')
      .select('badge.badge_key', 'badgeKey')
      .addSelect('badge.status', 'status')
      .addSelect('count(*)::int', 'count')
      .groupBy('badge.badge_key')
      .addGroupBy('badge.status')
      .getRawMany<{ badgeKey: string; status: string; count: number }>();
    return rows;
  }

  /**
   * One page of the accounts holding a badge, newest grant first.
   *
   * `profiles` is joined here and nowhere else in this file, and it is a join
   * inside the aggregate rather than across a module boundary: `user_badges`
   * cascades from that row. `identity` is not consulted at all — an address and
   * a number are its encrypted column pair, and a list of them is precisely what
   * the blind index exists to make impossible.
   */
  async badgeHolders(
    badgeKey: BadgeKey,
    status: 'active' | 'revoked' | undefined,
    page: { limit: number; offset: number },
  ): Promise<{ rows: (UserBadgeRow & { displayName: string | null })[]; total: number }> {
    const query = this.repository(UserBadgeRow)
      .createQueryBuilder('badge')
      .where('badge.badge_key = :badgeKey', { badgeKey });
    if (status !== undefined) query.andWhere('badge.status = :status', { status });

    const total = await query.getCount();
    const rows = await query
      .leftJoin(Profile, 'profile', 'profile.user_id = badge.user_id')
      .addSelect('profile.display_name', 'displayName')
      .orderBy('badge.granted_at', 'DESC')
      .addOrderBy('badge.user_id', 'ASC')
      .limit(page.limit)
      .offset(page.offset)
      .getRawAndEntities<{ displayName: string | null }>();

    return {
      // The entity is this query's own object and nothing else holds it, so
      // the display name is assigned onto it rather than spread into a copy
      // (`no-map-spread`).
      rows: rows.entities.map((entity, index) =>
        Object.assign(entity, { displayName: rows.raw[index]?.displayName ?? null }),
      ),
      total,
    };
  }

  /**
   * One repository, from the caller's transaction when there is one.
   *
   * Every method takes an optional `EntityManager` so a badge grant and its
   * `admin_audit` row commit together — CLAUDE.md requires the audit write to
   * be inside the transaction it records.
   */
  private repository<TEntity extends ObjectLiteral>(
    entity: new () => TEntity,
    manager?: EntityManager,
  ): Repository<TEntity> {
    return (manager ?? this.dataSource.manager).getRepository(entity);
  }
}

/** The account was erased while the request was in flight. */
export class ProfileMissingError extends Error {
  constructor(userId: string) {
    super(`No profile for ${userId}; the account may have been erased.`);
    this.name = 'ProfileMissingError';
  }
}
