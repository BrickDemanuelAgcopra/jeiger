/**
 * The `group` subject of organizer broadcasts (P88a · `NOT-1`; ADR-112).
 *
 * A group answers one audience rule, `members` — its **active** members;
 * pending, departed, removed and banned people are not members — and a custom
 * segment drawn from the same people. Only an approved group can be
 * addressed: a closed, suspended or deleted one has nobody left to reach, and
 * a pending one has nobody yet.
 *
 * Who may broadcast is `permission.group.broadcast` at the group, asked of
 * `RbacService` (held by the Primary, Co- and Assistant Organizer and a
 * Network Admin — PRD §12 q693). The export's own columns are the two facts
 * this module keeps about a membership that an organizer already sees in the
 * member directory: when somebody joined and their custom title.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  BroadcastAudienceRegistry,
  type BroadcastAudiencePage,
  type BroadcastAudienceSource,
  type BroadcastRuleAudience,
  type BroadcastSubjectDescription,
} from '../../notification/broadcasts/broadcast-audience.registry.js';
import { GroupStore } from '../group.store.js';

export const GROUP_BROADCAST_PERMISSION = 'permission.group.broadcast';

@Injectable()
export class GroupBroadcastAudience implements BroadcastAudienceSource, OnModuleInit {
  readonly subjectType = 'group' as const;
  readonly exportColumns = ['joined_at', 'custom_title'] as const;

  constructor(
    private readonly registry: BroadcastAudienceRegistry,
    private readonly store: GroupStore,
    private readonly rbac: RbacService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async describe(groupId: string): Promise<BroadcastSubjectDescription | null> {
    const group = await this.store.findById(groupId);
    return group?.status === 'approved' ? { name: group.name } : null;
  }

  async mayBroadcast(userId: string, groupId: string): Promise<boolean> {
    return this.rbac.can(userId, GROUP_BROADCAST_PERMISSION, groupId);
  }

  async count(groupId: string, audience: BroadcastRuleAudience): Promise<number> {
    this.assertMembers(audience);
    return this.store.activeMemberCount(groupId);
  }

  async page(
    groupId: string,
    audience: BroadcastRuleAudience,
    cursor: string | null,
    limit: number,
  ): Promise<BroadcastAudiencePage> {
    this.assertMembers(audience);
    const userIds = await this.store.activeMemberPage(groupId, cursor, limit);
    return {
      userIds,
      nextCursor: userIds.length < limit ? null : (userIds.at(-1) ?? null),
    };
  }

  async among(groupId: string, userIds: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.store.activeMembersAmong(groupId, userIds);
    return new Set(rows.map((row) => row.userId));
  }

  async exportCells(
    groupId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly (string | number | null)[]>> {
    const rows = await this.store.activeMembersAmong(groupId, userIds);
    return new Map(
      rows.map((row) => [row.userId, [row.joinedAt?.toISOString() ?? null, row.customTitle]]),
    );
  }

  /** P100e: a group's segment is asked within the group. */
  async segmentScope(groupId: string): Promise<readonly string[]> {
    return [groupId];
  }

  /** The service never asks a group for an event audience; a caller that did is a bug. */
  private assertMembers(audience: BroadcastRuleAudience): void {
    if (audience !== 'members') {
      throw new Error(`A group has no "${audience}" audience.`);
    }
  }
}
