/**
 * `GROUP_EVENTS`, answered from `GroupStore`. See the port for why these two
 * questions and no others leave the module.
 */

import { Injectable } from '@nestjs/common';

import type { GroupRow } from './entities/group.entity.js';
import type { GroupEventContext, GroupEventsPort } from './group-events.port.js';
import { GroupStore } from './group.store.js';

@Injectable()
export class GroupEventsProvider implements GroupEventsPort {
  constructor(private readonly store: GroupStore) {}

  async contextFor(groupId: string): Promise<GroupEventContext | undefined> {
    const row = await this.store.findById(groupId);
    return row === undefined ? undefined : toContext(row);
  }

  async contextsFor(groupIds: readonly string[]): Promise<ReadonlyMap<string, GroupEventContext>> {
    const rows = await this.store.findMany([...new Set(groupIds)]);
    return new Map([...rows].map(([id, row]) => [id, toContext(row)]));
  }

  async activeMemberIds(groupId: string): Promise<readonly string[]> {
    return this.store.activeMemberIds(groupId);
  }

  async isActiveMember(groupId: string, userId: string): Promise<boolean> {
    return (await this.store.member(groupId, userId))?.status === 'active';
  }
}

function toContext(row: GroupRow): GroupEventContext {
  return { status: row.status, visibility: row.visibility, name: row.name, slug: row.slug };
}
