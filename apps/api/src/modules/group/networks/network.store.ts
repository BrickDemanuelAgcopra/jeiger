/**
 * Every query over `networks` and `network_groups` (P100a · `NET-1`; ADR-135).
 *
 * The group module owns both tables beside `groups`, so this store is the one
 * place their SQL lives; nothing outside `modules/group` reads either.
 * A state move is **conditional on the status it expects**, wrapped in a CTE so
 * the count is the rows moved (P50: a bare `UPDATE … RETURNING` through
 * `manager.query` hands back `[rows, affected]`).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  REACHING_NETWORK_STATUSES,
  type NetworkGroupStatus,
  type NetworkStatus,
} from '@jeiger/contracts';
import { DataSource, In, type EntityManager } from 'typeorm';

import { NetworkGroupRow, NetworkRow } from './network.entity.js';

export type NewNetwork = Pick<
  NetworkRow,
  'slug' | 'name' | 'description' | 'websiteUrl' | 'socialLinks' | 'ownerUserId' | 'createdBy'
>;

/** A page of the admin list, newest first. */
export interface NetworkListPage {
  readonly rows: readonly NetworkRow[];
  readonly nextCursor: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

@Injectable()
export class NetworkStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /* ------------------------------------------------------------- networks */

  async findById(id: string, manager?: EntityManager): Promise<NetworkRow | undefined> {
    return (
      (await this.manager(manager).getRepository(NetworkRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  async findBySlug(slug: string, manager?: EntityManager): Promise<NetworkRow | undefined> {
    return (
      (await this.manager(manager).getRepository(NetworkRow).findOne({ where: { slug } })) ??
      undefined
    );
  }

  async findMany(ids: readonly string[]): Promise<Map<string, NetworkRow>> {
    if (ids.length === 0) return new Map();
    const rows = await this.dataSource.manager
      .getRepository(NetworkRow)
      .find({ where: { id: In([...ids]) } });
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** The row, locked for the rest of `manager`'s transaction. The parent lock every write takes. */
  async lock(id: string, manager: EntityManager): Promise<NetworkRow | undefined> {
    return (
      (await manager
        .getRepository(NetworkRow)
        .createQueryBuilder('network')
        .setLock('pessimistic_write')
        .where('network.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  async slugTaken(slug: string, exceptId?: string, manager?: EntityManager): Promise<boolean> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `SELECT id FROM networks WHERE slug = $1 AND ($2::uuid IS NULL OR id <> $2) LIMIT 1`,
      [slug, exceptId ?? null],
    );
    return rows.length > 0;
  }

  async insert(row: NewNetwork, manager: EntityManager): Promise<NetworkRow> {
    const repository = manager.getRepository(NetworkRow);
    return repository.save(repository.create({ ...row, status: 'pending' }));
  }

  async update(
    id: string,
    patch: Partial<NetworkRow>,
    manager: EntityManager,
  ): Promise<NetworkRow> {
    const repository = manager.getRepository(NetworkRow);
    await repository.update({ id }, patch);
    return repository.findOneOrFail({ where: { id } });
  }

  /** The admin list: newest first, keyset on `(created_at, id)`, optionally one status. */
  async list(
    status: NetworkStatus | undefined,
    cursor: { readonly createdAt: Date; readonly id: string } | null,
    limit: number,
  ): Promise<NetworkListPage> {
    const rows = await this.dataSource.manager
      .getRepository(NetworkRow)
      .createQueryBuilder('network')
      .where(status === undefined ? '1=1' : 'network.status = :status', { status })
      .andWhere(
        cursor === null
          ? '1=1'
          : '(network.created_at, network.id) < (:createdAt::timestamptz, :id::uuid)',
        cursor === null ? {} : { createdAt: cursor.createdAt.toISOString(), id: cursor.id },
      )
      .orderBy('network.created_at', 'DESC')
      .addOrderBy('network.id', 'DESC')
      .take(limit + 1)
      .getMany();
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      rows: page,
      nextCursor:
        rows.length > limit && last !== undefined
          ? `${last.createdAt.toISOString()}|${last.id}`
          : null,
    };
  }

  /* ------------------------------------------------------ network_groups */

  async membership(id: string, manager?: EntityManager): Promise<NetworkGroupRow | undefined> {
    return (
      (await this.manager(manager).getRepository(NetworkGroupRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /** The row locked `FOR UPDATE` — taken after the network's own lock (parent first). */
  async lockMembership(id: string, manager: EntityManager): Promise<NetworkGroupRow | undefined> {
    return (
      (await manager
        .getRepository(NetworkGroupRow)
        .createQueryBuilder('membership')
        .setLock('pessimistic_write')
        .where('membership.id = :id', { id })
        .getOne()) ?? undefined
    );
  }

  /** The one `invited` or `active` row between this network and this group, if any. */
  async liveMembership(
    networkId: string,
    groupId: string,
    manager?: EntityManager,
  ): Promise<NetworkGroupRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(NetworkGroupRow)
        .findOne({ where: { networkId, groupId, status: In(['invited', 'active']) } })) ?? undefined
    );
  }

  /** The network this group is active in, if any (q906: at most one). */
  async activeMembershipOfGroup(
    groupId: string,
    manager?: EntityManager,
  ): Promise<NetworkGroupRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(NetworkGroupRow)
        .findOne({ where: { groupId, status: 'active' } })) ?? undefined
    );
  }

  /** Every row for a network, optionally narrowed to some statuses, oldest first. */
  async membershipsOf(
    networkId: string,
    statuses?: readonly NetworkGroupStatus[],
    manager?: EntityManager,
  ): Promise<NetworkGroupRow[]> {
    return this.manager(manager)
      .getRepository(NetworkGroupRow)
      .find({
        where: {
          networkId,
          ...(statuses === undefined ? {} : { status: In([...statuses]) }),
        },
        order: { invitedAt: 'ASC', id: 'ASC' },
      });
  }

  /** The invitations waiting on one group, oldest first. */
  async invitationsFor(groupId: string): Promise<NetworkGroupRow[]> {
    return this.dataSource.manager.getRepository(NetworkGroupRow).find({
      where: { groupId, status: 'invited' },
      order: { invitedAt: 'ASC', id: 'ASC' },
    });
  }

  /** Active groups per network, for the lists. Absent means zero. */
  async activeGroupCounts(networkIds: readonly string[]): Promise<Map<string, number>> {
    if (networkIds.length === 0) return new Map();
    const rows = await this.dataSource.query<{ network_id: string; count: string }[]>(
      `SELECT network_id, count(*)::text AS count
         FROM network_groups
        WHERE network_id = ANY($1::uuid[]) AND status = 'active'
        GROUP BY network_id`,
      [[...networkIds]],
    );
    return new Map(rows.map((row) => [row.network_id, Number(row.count)]));
  }

  async insertMembership(
    row: Pick<NetworkGroupRow, 'networkId' | 'groupId' | 'invitedBy'> & {
      readonly invitedAt: Date;
    },
    manager: EntityManager,
  ): Promise<NetworkGroupRow> {
    const repository = manager.getRepository(NetworkGroupRow);
    return repository.save(repository.create({ ...row, status: 'invited' }));
  }

  /**
   * Move a row from `from` to `to`, stamping the instants the CHECKs demand.
   * Returns the moved row, or `undefined` when it was no longer in `from`.
   */
  async moveMembership(
    id: string,
    from: NetworkGroupStatus,
    to: NetworkGroupStatus,
    decidedBy: string,
    at: Date,
    manager: EntityManager,
  ): Promise<NetworkGroupRow | undefined> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE network_groups
            SET status = $3,
                decided_by = $4,
                joined_at = CASE WHEN $3 = 'active' THEN $5::timestamptz ELSE joined_at END,
                ended_at = CASE WHEN $3 IN ('invited', 'active') THEN NULL ELSE $5::timestamptz END
          WHERE id = $1 AND status = $2
          RETURNING id
       )
       SELECT id FROM moved`,
      [id, from, to, decidedBy, at.toISOString()],
    );
    if (rows.length === 0) return undefined;
    return this.membership(id, manager);
  }

  /** Every live row of a network, ended — a network that closes lets its groups go. */
  async endLiveMemberships(
    networkId: string,
    decidedBy: string,
    at: Date,
    manager: EntityManager,
  ): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH ended AS (
         UPDATE network_groups
            SET status = 'removed', decided_by = $2, ended_at = $3::timestamptz
          WHERE network_id = $1 AND status IN ('invited', 'active')
          RETURNING id
       )
       SELECT id FROM ended`,
      [networkId, decidedBy, at.toISOString()],
    );
    return rows.length;
  }

  /* -------------------------------------------------------- RBAC parents */

  /**
   * The networks whose admins reach this group (ADR-135 §2): the group is
   * `active` in it **and** the network is `approved`. Anything else — a
   * business id, a group outside every network, a suspended network — has no
   * parents.
   */
  async reachingNetworksOf(scopeId: string): Promise<string[]> {
    // `can()` is asked about any subject; one that is not a uuid is no group,
    // and PostgreSQL would refuse the cast rather than answer "none".
    if (!UUID.test(scopeId)) return [];
    const rows = await this.dataSource.query<{ network_id: string }[]>(
      `SELECT membership.network_id
         FROM network_groups membership
         JOIN networks network ON network.id = membership.network_id
        WHERE membership.group_id = $1
          AND membership.status = 'active'
          AND network.status = ANY($2::text[])`,
      [scopeId, [...REACHING_NETWORK_STATUSES]],
    );
    return rows.map((row) => row.network_id);
  }

  /* ---------------------------------------------------------- audience */

  /*
   * P100b · `NOT-1`: a network broadcast's people — every active member of a
   * group that is `active` in the network and itself `approved`, **once each**
   * however many of those groups they belong to (q690). `NETWORK_AUDIENCE`
   * is the one definition the four reads share, so the count, the pages, a
   * custom segment's check and the export cannot disagree about who is in it.
   */

  async audienceCount(networkId: string): Promise<number> {
    const rows = await this.dataSource.query<{ n: number }[]>(
      `${NETWORK_AUDIENCE} SELECT count(DISTINCT user_id)::int AS n FROM reached`,
      [networkId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** Up to `limit` distinct account ids after `after` (exclusive), ascending — the keyset. */
  async audiencePage(networkId: string, after: string | null, limit: number): Promise<string[]> {
    const rows = await this.dataSource.query<{ user_id: string }[]>(
      `${NETWORK_AUDIENCE}
       SELECT DISTINCT user_id FROM reached
        WHERE $2::uuid IS NULL OR user_id > $2::uuid
        ORDER BY user_id
        LIMIT $3`,
      [networkId, after, limit],
    );
    return rows.map((row) => row.user_id);
  }

  /**
   * Which of these accounts are in the audience, with how many of the
   * network's groups each belongs to and when they first joined one.
   */
  async audienceAmong(
    networkId: string,
    userIds: readonly string[],
  ): Promise<{ userId: string; groupCount: number; joinedAt: Date | null }[]> {
    if (userIds.length === 0) return [];
    const rows = await this.dataSource.query<
      { user_id: string; group_count: number; joined_at: Date | null }[]
    >(
      `${NETWORK_AUDIENCE}
       SELECT user_id, count(*)::int AS group_count, min(joined_at) AS joined_at
         FROM reached
        WHERE user_id = ANY($2::uuid[])
        GROUP BY user_id`,
      [networkId, [...userIds]],
    );
    return rows.map((row) => ({
      userId: row.user_id,
      groupCount: Number(row.group_count),
      joinedAt: row.joined_at === null ? null : new Date(row.joined_at),
    }));
  }

  /**
   * P100e: the groups a network's audience is drawn from — active in it and
   * themselves approved, the `NETWORK_AUDIENCE` rule — which a saved segment's
   * rules are asked within.
   */
  async audienceGroupIds(networkId: string): Promise<string[]> {
    const rows = await this.dataSource.query<{ group_id: string }[]>(
      `SELECT membership.group_id
         FROM network_groups membership
         JOIN groups grp ON grp.id = membership.group_id AND grp.status = 'approved'
        WHERE membership.network_id = $1 AND membership.status = 'active'
        ORDER BY membership.group_id`,
      [networkId],
    );
    return rows.map((row) => row.group_id);
  }

  /* ------------------------------------------------------------- erasure */

  /** The networks an account founded, for its data export. */
  async foundedBy(userId: string, manager?: EntityManager): Promise<NetworkRow[]> {
    return this.manager(manager)
      .getRepository(NetworkRow)
      .find({ where: { ownerUserId: userId }, order: { createdAt: 'ASC' } });
  }

  /**
   * Forget an account in both tables. The network and its history survive —
   * a network does not end because its founder left (the group arrangement).
   */
  async forget(userId: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE networks
          SET owner_user_id = CASE WHEN owner_user_id = $1 THEN NULL ELSE owner_user_id END,
              created_by = CASE WHEN created_by = $1 THEN NULL ELSE created_by END,
              decided_by = CASE WHEN decided_by = $1 THEN NULL ELSE decided_by END
        WHERE $1 IN (owner_user_id, created_by, decided_by)`,
      [userId],
    );
    await manager.query(
      `UPDATE network_groups
          SET invited_by = CASE WHEN invited_by = $1 THEN NULL ELSE invited_by END,
              decided_by = CASE WHEN decided_by = $1 THEN NULL ELSE decided_by END
        WHERE $1 IN (invited_by, decided_by)`,
      [userId],
    );
  }
}

/**
 * One row per (person, group) for the network's reachable members: `$1` is the
 * network. Groups joined to the network but not approved themselves (closed,
 * suspended, deleted) reach nobody, the rule a group's own broadcast keeps.
 */
const NETWORK_AUDIENCE = `WITH reached AS (
  SELECT member.user_id, member.joined_at
    FROM group_members member
    JOIN network_groups membership
      ON membership.group_id = member.group_id
     AND membership.network_id = $1
     AND membership.status = 'active'
    JOIN groups grp ON grp.id = member.group_id AND grp.status = 'approved'
   WHERE member.status = 'active'
)`;
