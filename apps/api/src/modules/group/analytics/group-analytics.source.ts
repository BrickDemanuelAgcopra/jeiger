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

const GONE = `('left', 'removed', 'banned')`;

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
    const [created, joined, left, members] = await Promise.all([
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
    ]);
    return [
      ...analyticsFactsOf(
        'groups.created',
        created.map((row) => ({ value: row.value })),
      ),
      ...analyticsFactsOf('group.members_joined', perGroup(joined)),
      ...analyticsFactsOf('group.members_left', perGroup(left)),
      ...analyticsFactsOf('group.members', perGroup(members)),
    ];
  }
}
