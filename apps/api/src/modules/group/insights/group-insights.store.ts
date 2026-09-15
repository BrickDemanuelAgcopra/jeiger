/**
 * `group_statistics` and `organizer_reputation`, and the figures this module
 * contributes to both from its own tables (`GRP-4`; P50 · TASK-050). Nothing
 * outside this module calls it.
 *
 * Both read models are **rebuilt whole** on every refresh rather than nudged:
 * the reason the review aggregate is, and a nightly job that upserts a complete
 * row cannot drift.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { GroupStatisticsRow, OrganizerReputationRow } from '../entities/group-discussion.entity.js';

export type StatisticsWrite = Omit<GroupStatisticsRow, never>;
export type ReputationWrite = Pick<
  OrganizerReputationRow,
  | 'userId'
  | 'score'
  | 'components'
  | 'eventsHeld'
  | 'eventsCancelled'
  | 'ratingCount'
  | 'groupsRun'
  | 'activeMembers'
  | 'superOrganizer'
  | 'featured'
  | 'computedAt'
>;

export interface MemberFigures {
  readonly active: number;
  readonly joined: number;
  readonly left: number;
}

@Injectable()
export class GroupInsightsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* -------------------------------------------------------------- statistics */

  async statisticsFor(groupId: string): Promise<GroupStatisticsRow | undefined> {
    return (
      (await this.manager().getRepository(GroupStatisticsRow).findOne({ where: { groupId } })) ??
      undefined
    );
  }

  async saveStatistics(row: StatisticsWrite): Promise<void> {
    await this.manager().getRepository(GroupStatisticsRow).upsert(row, ['groupId']);
  }

  /**
   * Active members now; joined and left since `since`. `group_members` keeps one
   * row per person per group, so "left" is a row that moved to `left`, `removed`
   * or `banned` and was last touched inside the window (q296).
   */
  async memberFigures(groupId: string, since: Date): Promise<MemberFigures> {
    const rows: MemberFigures[] = await this.manager().query(
      `SELECT count(*) FILTER (WHERE status = 'active')::int AS active,
              count(*) FILTER (WHERE status = 'active' AND joined_at >= $2)::int AS joined,
              count(*) FILTER (WHERE status IN ('left', 'removed', 'banned')
                                 AND updated_at >= $2)::int AS "left"
         FROM group_members
        WHERE group_id = $1`,
      [groupId, since],
    );
    return rows[0] ?? { active: 0, joined: 0, left: 0 };
  }

  /* --------------------------------------------------------------- organizers */

  /** The approved groups this account is Primary Organizer of, with their member counts. */
  async groupsRunBy(userId: string): Promise<{ id: string; memberCount: number }[]> {
    const rows: { id: string; member_count: number }[] = await this.manager().query(
      `SELECT id, member_count FROM groups
        WHERE primary_organizer_id = $1 AND status = 'approved'`,
      [userId],
    );
    return rows.map((row) => ({ id: row.id, memberCount: row.member_count }));
  }

  async primaryOrganizerIds(): Promise<string[]> {
    const rows: { id: string }[] = await this.manager().query(
      `SELECT DISTINCT primary_organizer_id AS id FROM groups
        WHERE primary_organizer_id IS NOT NULL AND status = 'approved'`,
    );
    return rows.map((row) => row.id);
  }

  /* --------------------------------------------------------------- reputation */

  async reputationOf(
    userId: string,
    manager?: EntityManager,
  ): Promise<OrganizerReputationRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(OrganizerReputationRow)
        .findOne({ where: { userId } })) ?? undefined
    );
  }

  async lockReputation(
    userId: string,
    manager: EntityManager,
  ): Promise<OrganizerReputationRow | undefined> {
    return (
      (await manager
        .getRepository(OrganizerReputationRow)
        .createQueryBuilder('reputation')
        .setLock('pessimistic_write')
        .where('reputation.user_id = :userId', { userId })
        .getOne()) ?? undefined
    );
  }

  /** The computed columns. Suppression is the administrator's and is never written here. */
  async saveReputation(row: ReputationWrite, manager: EntityManager): Promise<void> {
    await manager
      .getRepository(OrganizerReputationRow)
      .createQueryBuilder()
      .insert()
      .into(OrganizerReputationRow)
      .values(row)
      .orUpdate(
        [
          'score',
          'components_json',
          'events_held',
          'events_cancelled',
          'rating_count',
          'groups_run',
          'active_members',
          'super_organizer',
          'featured',
          'computed_at',
          'updated_at',
        ],
        ['user_id'],
      )
      .execute();
  }

  async setSuppressed(
    userId: string,
    suppression: { readonly reason: string; readonly by: string } | null,
    manager: EntityManager,
  ): Promise<void> {
    const repository = manager.getRepository(OrganizerReputationRow);
    if (suppression === null) {
      await repository.update(
        { userId },
        { suppressed: false, suppressedReason: null, suppressedBy: null, suppressedAt: null },
      );
      return;
    }
    await repository
      .createQueryBuilder()
      .insert()
      .into(OrganizerReputationRow)
      .values({
        userId,
        computedAt: new Date(),
        suppressed: true,
        suppressedReason: suppression.reason,
        suppressedBy: suppression.by,
        suppressedAt: new Date(),
        superOrganizer: false,
        featured: false,
      })
      .orUpdate(
        [
          'suppressed',
          'suppressed_reason',
          'suppressed_by',
          'suppressed_at',
          'super_organizer',
          'featured',
          'updated_at',
        ],
        ['user_id'],
      )
      .execute();
  }

  async page(
    limit: number,
    offset: number,
  ): Promise<{ rows: OrganizerReputationRow[]; total: number }> {
    const [rows, total] = await this.manager()
      .getRepository(OrganizerReputationRow)
      .findAndCount({ order: { score: 'DESC', userId: 'ASC' }, take: limit, skip: offset });
    return { rows, total };
  }

  /** Accounts holding a recognition now, so the nightly pass can take it off somebody who stopped organizing. */
  async recognisedIds(): Promise<string[]> {
    const rows: { user_id: string }[] = await this.manager().query(
      `SELECT user_id FROM organizer_reputation WHERE super_organizer OR featured`,
    );
    return rows.map((row) => row.user_id);
  }

  async featured(limit: number): Promise<OrganizerReputationRow[]> {
    return this.manager()
      .getRepository(OrganizerReputationRow)
      .find({ where: { featured: true }, order: { score: 'DESC', userId: 'ASC' }, take: limit });
  }

  async deleteReputation(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager.getRepository(OrganizerReputationRow).delete({ userId });
    return result.affected ?? 0;
  }
}
