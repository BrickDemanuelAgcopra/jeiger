/**
 * `group`'s figures for §34's Organizer dashboard (P89 · `ANA-1`): groups
 * created, members who joined and left, and the membership at the end of the
 * day — the "members, growth" a time series needs and the `group_statistics`
 * snapshot (P50) cannot give, because a snapshot has no yesterday.
 *
 * `group_members` keeps one row per person per group and moves it to `left`,
 * `removed` or `banned`, so "left on this day" is a row that moved then
 * (`updated_at`, the rule `GroupInsightsStore` already uses) and "a member at
 * the end of the day" is joined by then and either still active or gone only
 * later. A person who left and re-joined is one row and counts once.
 *
 * **A Pro Network's members (P100c · `NET-1`)** are people, not memberships:
 * somebody in three of a network's groups is one member, so the network's
 * figures are counted over `(network, person)` and never summed from its
 * groups'. A person is a member of the network at an instant when a group they
 * belong to then was active in the network then (`network_groups.joined_at` /
 * `ended_at`). "Joined" and "left" are the difference between the start and
 * the end of the day — so a group joining the network brings its members in as
 * new members, and somebody who joined and left within the day is neither.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { analyticsFactsOf, type AnalyticsFactDraft } from '@jeiger/contracts';
import type { DataSource } from 'typeorm';

import { AnalyticsSourceRegistry } from '../../analytics/sources/analytics-source.registry.js';

interface GroupCountRow {
  group_id: string;
  value: string;
}

interface NetworkMembersRow {
  network_id: string;
  members: string;
  joined: string;
  left_count: string;
}

interface NetworkCountRow {
  network_id: string;
  value: string;
}

const GONE = `('left', 'removed', 'banned')`;

/** Every `(network, person)` pair that was a member at the instant `$at`. */
const networkMembersAt = (at: string) => `
  SELECT DISTINCT ng.network_id, gm.user_id
    FROM network_groups ng
    JOIN group_members gm ON gm.group_id = ng.group_id
   WHERE ng.joined_at < ${at} AND (ng.ended_at IS NULL OR ng.ended_at >= ${at})
     AND gm.joined_at < ${at}
     AND (gm.status = 'active' OR (gm.status IN ${GONE} AND gm.updated_at >= ${at}))`;

const NETWORK_MEMBERS_SQL = `
  WITH at_start AS (${networkMembersAt('$1')}),
       at_end AS (${networkMembersAt('$2')})
  SELECT COALESCE(e.network_id, s.network_id) AS network_id,
         count(e.user_id) AS members,
         count(e.user_id) FILTER (WHERE s.user_id IS NULL) AS joined,
         count(s.user_id) FILTER (WHERE e.user_id IS NULL) AS left_count
    FROM at_end e
    FULL JOIN at_start s ON s.network_id = e.network_id AND s.user_id = e.user_id
   GROUP BY 1`;

const NETWORK_GROUPS_SQL = `
  SELECT network_id, count(DISTINCT group_id) AS value FROM network_groups
   WHERE joined_at < $1 AND (ended_at IS NULL OR ended_at >= $1)
   GROUP BY network_id`;

const perNetwork = <Row extends { network_id: string }>(
  rows: readonly Row[],
  value: (row: Row) => string,
) => rows.map((row) => ({ subjects: { network: row.network_id }, value: value(row) }));

const perGroup = (rows: readonly GroupCountRow[]) =>
  rows.map((row) => ({ subjects: { group: row.group_id }, value: row.value }));

@Injectable()
export class GroupAnalyticsSource implements OnModuleInit {
  constructor(
    private readonly registry: AnalyticsSourceRegistry,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'group',
      factsFor: async (from, until) => this.factsFor(from, until),
    });
  }

  async factsFor(from: Date, until: Date): Promise<AnalyticsFactDraft[]> {
    const window = [from, until];
    const [created, joined, left, members, networkMembers, networkGroups] = await Promise.all([
      this.dataSource.query<{ value: string }[]>(
        `SELECT count(*) AS value FROM groups WHERE created_at >= $1 AND created_at < $2`,
        window,
      ),
      this.dataSource.query<GroupCountRow[]>(
        `SELECT group_id, count(*) AS value FROM group_members
          WHERE joined_at >= $1 AND joined_at < $2 GROUP BY group_id`,
        window,
      ),
      this.dataSource.query<GroupCountRow[]>(
        `SELECT group_id, count(*) AS value FROM group_members
          WHERE status IN ${GONE} AND updated_at >= $1 AND updated_at < $2 GROUP BY group_id`,
        window,
      ),
      this.dataSource.query<GroupCountRow[]>(
        `SELECT group_id, count(*) AS value FROM group_members
          WHERE joined_at < $1
            AND (status = 'active' OR (status IN ${GONE} AND updated_at >= $1))
          GROUP BY group_id`,
        [until],
      ),
      this.dataSource.query<NetworkMembersRow[]>(NETWORK_MEMBERS_SQL, window),
      this.dataSource.query<NetworkCountRow[]>(NETWORK_GROUPS_SQL, [until]),
    ]);
    return [
      ...analyticsFactsOf(
        'groups.created',
        created.map((row) => ({ value: row.value })),
      ),
      ...analyticsFactsOf('group.members_joined', perGroup(joined)),
      ...analyticsFactsOf('group.members_left', perGroup(left)),
      ...analyticsFactsOf('group.members', perGroup(members)),
      ...analyticsFactsOf(
        'network.groups',
        perNetwork(networkGroups, (row) => row.value),
      ),
      ...analyticsFactsOf(
        'network.members',
        perNetwork(networkMembers, (row) => row.members),
      ),
      ...analyticsFactsOf(
        'network.members_joined',
        perNetwork(networkMembers, (row) => row.joined),
      ),
      ...analyticsFactsOf(
        'network.members_left',
        perNetwork(networkMembers, (row) => row.left_count),
      ),
    ];
  }
}
