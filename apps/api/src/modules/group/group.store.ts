/**
 * Every read and write of `groups`, `group_membership_questions` and
 * `group_members` (feature map §10, `GRP-1`..`GRP-3`).
 *
 * The store/service split every module here makes: SQL and row shapes on this
 * side, rules and transactions on the other. Four things about *this* one are
 * worth knowing before reading the services.
 *
 * ## Every method takes an optional `EntityManager`
 *
 * Because almost nothing in this module is one write. Approving a group changes
 * its status *and* writes an `admin_audit` row; approving a member changes the
 * membership *and* bumps `groups.member_count`; creating a group writes the row
 * *and* counts the creator's existing ones against `groups.max`. Each of those
 * has to commit as one thing, so the caller owns the transaction and passes it
 * down — the arrangement `BusinessStore` and `EventDraftStore` already have.
 *
 * ## `member_count` is bumped by SQL, never read-modify-written
 *
 * `UPDATE groups SET member_count = member_count + $1` inside the caller's
 * transaction. Reading the number into JavaScript and writing it back would
 * lose one of two concurrent joins, and the column exists precisely so nobody
 * has to `COUNT(*)`.
 *
 * ## The indexer's reads are batched, the queue's reads are keyset
 *
 * A reindex loads five hundred groups a page, so `findMany`, `questionsForMany`
 * and `countMembersFor` are all `IN (…)` queries rather than a loop — the
 * difference between a rebuild that takes minutes and one that takes a day.
 * `scanIds` walks by primary key, which is stable under concurrent inserts, so
 * the stale sweep cannot delete a live document.
 *
 * ## Duplicate candidates come back on *name* alone
 *
 * The proximity half of `scoreGroupDuplicate` is applied in the service, not
 * here, because a group's place is a `location_id` rather than a `geom` — and
 * resolving a location to a centroid is `modules/geo`'s job, not a join this
 * module is allowed to write. So the query over-fetches on trigram similarity
 * and the scorer narrows. A candidate the query misses is a duplicate nobody
 * ever sees, which is the argument `DuplicateDetectionService` makes for
 * over-fetching too.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, type EntityManager } from 'typeorm';
import {
  PER_GROUP_BILLABLE_STATUSES,
  type GroupMemberStatus,
  type GroupStatus,
  type GroupVisibility,
  type PolicyFinding,
} from '@jeiger/contracts';

import { GroupMemberRow } from './entities/group-member.entity.js';
import { GroupQuestionRow } from './entities/group-question.entity.js';
import { GroupRow } from './entities/group.entity.js';

/** What a new group needs before defaults fill in the rest. */
export interface NewGroup {
  readonly slug: string;
  readonly name: string;
  readonly currency: string;
  readonly createdBy: string;
  readonly primaryOrganizerId: string;
  readonly status: GroupStatus;
}

/** One question, as the organizer's form submits it. */
export interface QuestionInput {
  readonly prompt: string;
  readonly required: boolean;
}

/** The reviewer's evidence, written when a group enters the queue. */
export interface ReviewEvidence {
  readonly duplicateOfId: string | null;
  readonly duplicateScore: number | null;
  readonly policyFindings: readonly PolicyFinding[];
}

/** A candidate for duplicate detection: name and place, nothing else. */
export interface DuplicateGroupRow {
  readonly id: string;
  readonly name: string;
  readonly locationId: string | null;
}

export interface MemberFilter {
  readonly groupId: string;
  readonly statuses?: readonly GroupMemberStatus[];
  readonly limit: number;
  readonly offset: number;
}

export interface GroupListFilter {
  readonly statuses?: readonly GroupStatus[];
  /**
   * §40's *Groups ▸ Private* screen, which is a filter of *All* rather than a
   * different list — the same shape the events console takes for its six.
   */
  readonly visibilities?: readonly GroupVisibility[];
  readonly query?: string | undefined;
  readonly limit: number;
  readonly offset: number;
}

@Injectable()
export class GroupStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /*
   * -------------------------------------------------------------------- read
   */

  async findById(id: string, manager?: EntityManager): Promise<GroupRow | undefined> {
    return (
      (await this.manager(manager).getRepository(GroupRow).findOne({ where: { id } })) ?? undefined
    );
  }

  async findBySlug(slug: string, manager?: EntityManager): Promise<GroupRow | undefined> {
    return (
      (await this.manager(manager).getRepository(GroupRow).findOne({ where: { slug } })) ??
      undefined
    );
  }

  /** Batched, for the indexer. Keyed by id; an id nobody knows about is absent. */
  async findMany(ids: readonly string[], manager?: EntityManager): Promise<Map<string, GroupRow>> {
    if (ids.length === 0) return new Map();

    const rows = await this.manager(manager)
      .getRepository(GroupRow)
      .find({ where: { id: In([...ids]) } });

    return new Map(rows.map((row) => [row.id, row]));
  }

  /** Whether a chosen URL is taken, ignoring one group so a rename can keep its own. */
  async slugTaken(slug: string, exceptId?: string, manager?: EntityManager): Promise<boolean> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `SELECT id FROM groups WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2) LIMIT 1`,
      [slug, exceptId ?? null],
    );
    return rows.length > 0;
  }

  /**
   * How many groups this account already runs, against the `groups.max` limit.
   *
   * `rejected` and `deleted` are excluded: a plan sells how many groups somebody
   * may *have*, and one that was turned down or thrown away is not one of them.
   * A `pending` group counts, because otherwise the limit is bypassed by
   * creating ten and waiting.
   */
  async countOwned(userId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(GroupRow)
      .count({
        where: {
          primaryOrganizerId: userId,
          status: In(['pending', 'approved', 'closed', 'suspended'] satisfies GroupStatus[]),
        },
      });
  }

  /**
   * TASK-092f · how many groups a per-group plan charges this account for:
   * the ones it runs whose status is in `PER_GROUP_BILLABLE_STATUSES` (live
   * groups, q811). A different list from `countOwned`'s — the limit counts
   * what somebody *has*, the price what they *run*.
   */
  async countBillable(userId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(GroupRow)
      .count({
        where: { primaryOrganizerId: userId, status: In([...PER_GROUP_BILLABLE_STATUSES]) },
      });
  }

  /** The keyset walk a full reindex uses. Stable under concurrent inserts. */
  async scanIds(after: string | null, limit: number, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager)
      .getRepository(GroupRow)
      .createQueryBuilder('grp')
      .select('grp.id', 'id')
      .where(after === null ? '1 = 1' : 'grp.id > :after', { after })
      .orderBy('grp.id', 'ASC')
      .limit(limit)
      .getRawMany<{ id: string }>();

    return rows.map((row) => row.id);
  }

  /** The admin console's list, and the approval queue's count. */
  async list(
    filter: GroupListFilter,
    manager?: EntityManager,
  ): Promise<{ items: GroupRow[]; total: number }> {
    const builder = this.manager(manager)
      .getRepository(GroupRow)
      .createQueryBuilder('grp')
      .orderBy('grp.created_at', 'ASC')
      .skip(filter.offset)
      .take(filter.limit);

    if (filter.statuses !== undefined && filter.statuses.length > 0) {
      builder.andWhere('grp.status IN (:...statuses)', { statuses: [...filter.statuses] });
    }
    if (filter.visibilities !== undefined && filter.visibilities.length > 0) {
      builder.andWhere('grp.visibility IN (:...visibilities)', {
        visibilities: [...filter.visibilities],
      });
    }
    if (filter.query !== undefined && filter.query.trim().length > 0) {
      builder.andWhere('(grp.name ILIKE :q OR grp.slug ILIKE :q)', {
        q: `%${filter.query.trim()}%`,
      });
    }

    const [items, total] = await builder.getManyAndCount();
    return { items, total };
  }

  /** The groups one account runs, whatever their state. */
  async ownedBy(userId: string, manager?: EntityManager): Promise<GroupRow[]> {
    return this.manager(manager)
      .getRepository(GroupRow)
      .find({ where: { primaryOrganizerId: userId }, order: { createdAt: 'ASC' } });
  }

  /*
   * ------------------------------------------------------------------- write
   */

  async insert(row: NewGroup & Partial<GroupRow>, manager?: EntityManager): Promise<GroupRow> {
    const repository = this.manager(manager).getRepository(GroupRow);
    return repository.save(repository.create(row));
  }

  /** Patch and return the row, or `undefined` if it is gone. */
  async update(
    id: string,
    patch: Partial<GroupRow>,
    manager?: EntityManager,
  ): Promise<GroupRow | undefined> {
    const repository = this.manager(manager).getRepository(GroupRow);
    await repository.update({ id }, patch);
    return (await repository.findOne({ where: { id } })) ?? undefined;
  }

  /**
   * Move `member_count` by a delta, in SQL.
   *
   * `GREATEST(0, …)` because the column has a non-negative CHECK and a
   * redelivered decrement must not take the row below zero and abort a
   * transaction that is otherwise correct. Losing a count is recoverable;
   * failing a leave is not.
   */
  async bumpMemberCount(id: string, delta: number, manager?: EntityManager): Promise<void> {
    await this.manager(manager).query(
      `UPDATE groups SET member_count = GREATEST(0, member_count + $2), updated_at = now() WHERE id = $1`,
      [id, delta],
    );
  }

  /*
   * --------------------------------------------------------------- questions
   */

  async questionsFor(groupId: string, manager?: EntityManager): Promise<GroupQuestionRow[]> {
    return this.manager(manager)
      .getRepository(GroupQuestionRow)
      .find({ where: { groupId }, order: { position: 'ASC' } });
  }

  /**
   * Replace the whole set.
   *
   * Replace rather than diff, for the reason `TopicService.assign` gives: the
   * organizer is editing a list, and a diff computed by two clients at once
   * produces an order neither chose. New ids each time, which is why answers
   * are presented by joining against the *current* questions.
   */
  async setQuestions(
    groupId: string,
    questions: readonly QuestionInput[],
    manager: EntityManager,
  ): Promise<GroupQuestionRow[]> {
    const repository = manager.getRepository(GroupQuestionRow);
    await repository.delete({ groupId });
    if (questions.length === 0) return [];

    await repository.insert(
      questions.map((question, position) => ({
        groupId,
        position,
        prompt: question.prompt,
        required: question.required,
      })),
    );
    return repository.find({ where: { groupId }, order: { position: 'ASC' } });
  }

  /*
   * ----------------------------------------------------------------- members
   */

  async member(
    groupId: string,
    userId: string,
    manager?: EntityManager,
  ): Promise<GroupMemberRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(GroupMemberRow)
        .findOne({ where: { groupId, userId } })) ?? undefined
    );
  }

  async memberById(id: string, manager?: EntityManager): Promise<GroupMemberRow | undefined> {
    return (
      (await this.manager(manager).getRepository(GroupMemberRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async members(
    filter: MemberFilter,
    manager?: EntityManager,
  ): Promise<{ items: GroupMemberRow[]; total: number }> {
    const where =
      filter.statuses === undefined || filter.statuses.length === 0
        ? { groupId: filter.groupId }
        : { groupId: filter.groupId, status: In([...filter.statuses]) };

    const [items, total] = await this.manager(manager)
      .getRepository(GroupMemberRow)
      .findAndCount({
        where,
        order: { createdAt: 'ASC' },
        skip: filter.offset,
        take: filter.limit,
      });

    return { items, total };
  }

  /** Every membership one account holds, for "my groups" and for erasure. */
  async membershipsOf(userId: string, manager?: EntityManager): Promise<GroupMemberRow[]> {
    return this.manager(manager)
      .getRepository(GroupMemberRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } });
  }

  async upsertMember(
    row: Partial<GroupMemberRow> & { groupId: string; userId: string; status: GroupMemberStatus },
    manager: EntityManager,
  ): Promise<GroupMemberRow> {
    const repository = manager.getRepository(GroupMemberRow);
    const existing = await repository.findOne({
      where: { groupId: row.groupId, userId: row.userId },
    });

    if (existing === undefined || existing === null) {
      return repository.save(repository.create(row));
    }
    await repository.update({ id: existing.id }, row);
    return (await repository.findOne({ where: { id: existing.id } })) ?? existing;
  }

  async updateMember(
    id: string,
    patch: Partial<GroupMemberRow>,
    manager: EntityManager,
  ): Promise<GroupMemberRow | undefined> {
    const repository = manager.getRepository(GroupMemberRow);
    await repository.update({ id }, patch);
    return (await repository.findOne({ where: { id } })) ?? undefined;
  }

  /**
   * Every active member of one group, for `GROUP_EVENTS`' announcement.
   *
   * Ids only: the notification engine resolves each recipient's addresses and
   * preferences itself, and a list of names here would be a roster leaving the
   * module for no reason.
   */
  async activeMemberIds(groupId: string, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager).query<{ user_id: string }[]>(
      `SELECT user_id FROM group_members WHERE group_id = $1 AND status = 'active'`,
      [groupId],
    );
    return rows.map((row) => row.user_id);
  }

  /*
   * P88a · `NOT-1`: the reads behind `GroupBroadcastAudience`. Active members
   * only, keyset-paged on the account id — an offset page over a table being
   * written skips people (P82a) — and ids only, for `activeMemberIds`' reason.
   */

  async activeMemberCount(groupId: string): Promise<number> {
    const rows = await this.dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM group_members WHERE group_id = $1 AND status = 'active'`,
      [groupId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  async activeMemberPage(groupId: string, after: string | null, limit: number): Promise<string[]> {
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `SELECT user_id FROM group_members
        WHERE group_id = $1 AND status = 'active' AND ($2::uuid IS NULL OR user_id > $2::uuid)
        ORDER BY user_id
        LIMIT $3`,
      [groupId, after, limit],
    );
    return rows.map((row) => row.user_id);
  }

  /** Which of these accounts are active members, with what the export shows about each. */
  async activeMembersAmong(
    groupId: string,
    userIds: readonly string[],
  ): Promise<{ userId: string; joinedAt: Date | null; customTitle: string | null }[]> {
    if (userIds.length === 0) return [];
    const rows = await this.dataSource.query<
      { user_id: string; joined_at: Date | null; custom_title: string | null }[]
    >(
      `SELECT user_id, joined_at, custom_title FROM group_members
        WHERE group_id = $1 AND status = 'active' AND user_id = ANY($2::uuid[])`,
      [groupId, [...userIds]],
    );
    return rows.map((row) => ({
      userId: row.user_id,
      joinedAt: row.joined_at === null ? null : new Date(row.joined_at),
      customTitle: row.custom_title,
    }));
  }

  /**
   * P100e: which of these accounts are active members of any of these groups,
   * and when each first joined one of them — a segment's `group` and
   * `joined_within` rules. A `joined_at` the row never recorded is `null`.
   */
  async activeMembershipsAcross(
    groupIds: readonly string[],
    userIds: readonly string[],
  ): Promise<{ userId: string; firstJoinedAt: Date | null }[]> {
    if (groupIds.length === 0 || userIds.length === 0) return [];
    const rows = await this.dataSource.query<{ user_id: string; first_joined_at: Date | null }[]>(
      `SELECT user_id, min(joined_at) AS first_joined_at FROM group_members
        WHERE status = 'active' AND group_id = ANY($1::uuid[]) AND user_id = ANY($2::uuid[])
        GROUP BY user_id`,
      [[...groupIds], [...userIds]],
    );
    return rows.map((row) => ({
      userId: row.user_id,
      firstJoinedAt: row.first_joined_at === null ? null : new Date(row.first_joined_at),
    }));
  }

  /** Every group this account is an active member of. Batched for the presenter. */
  async activeMembershipGroupIds(userId: string, manager?: EntityManager): Promise<string[]> {
    const rows = await this.manager(manager).query<{ group_id: string }[]>(
      `SELECT group_id FROM group_members WHERE user_id = $1 AND status = 'active'`,
      [userId],
    );
    return rows.map((row) => row.group_id);
  }

  /**
   * Erasure: drop every membership this account holds, and say which groups.
   *
   * **The raw result is `[rows, rowCount]`, not `rows`.** TypeORM's Postgres
   * runner returns that pair for an `UPDATE` or a `DELETE` — even one with
   * `RETURNING` — and reading it as rows yields a two-element array of
   * `undefined`, so the erasure receipt would always say "2". Found by the
   * integration suite; a fake store cannot show it.
   */
  async deleteMembershipsFor(userId: string, manager: EntityManager): Promise<string[]> {
    const [rows] = await manager.query<[{ group_id: string }[], number]>(
      `DELETE FROM group_members WHERE user_id = $1 RETURNING group_id`,
      [userId],
    );
    return rows.map((row) => row.group_id);
  }

  /*
   * -------------------------------------------------------------- duplicates
   */

  /**
   * Groups whose name is trigram-similar to this one.
   *
   * Deliberately wider than the threshold — `%` uses PostgreSQL's own
   * `pg_trgm.similarity_threshold` — because the scorer narrows and a candidate
   * the query never returns is a duplicate nobody ever sees. `rejected` and
   * `deleted` rows are excluded: they are not groups anybody could be
   * duplicating.
   */
  async duplicateCandidates(
    name: string,
    limit: number,
    exceptId?: string,
    manager?: EntityManager,
  ): Promise<DuplicateGroupRow[]> {
    return this.manager(manager).query<DuplicateGroupRow[]>(
      `
      SELECT id, name, location_id AS "locationId"
        FROM groups
       WHERE status NOT IN ('rejected', 'deleted')
         AND ($3::uuid IS NULL OR id <> $3)
         AND name % $1
       LIMIT $2
      `,
      [name, limit, exceptId ?? null],
    );
  }
}
