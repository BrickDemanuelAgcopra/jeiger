/**
 * Members of your groups for the event invitee picker (TASK-170 · `EVT-11`;
 * PRD §12 q1266). Registered into the event module's `InviteeSourceRegistry`,
 * injected by nothing.
 *
 * Only groups that are **approved** and in which the organizer is an
 * **active** member, and never one that hides its member list
 * (`hidden_sections` holds `member_list`): the picker must not show a member
 * anybody the group's own page would not. Bounded — the organizer's newest
 * groups first, a page of members from each.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';

import { InviteeSourceRegistry } from '../event/invitees/invitee-source.registry.js';
import { GroupStore } from './group.store.js';

/** How many of the organizer's groups are asked. */
export const INVITEE_GROUPS_MAX = 10;

@Injectable()
export class GroupInviteeSource implements OnModuleInit {
  constructor(
    private readonly registry: InviteeSourceRegistry,
    private readonly store: GroupStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'group.members',
      source: 'group_members',
      suggest: async (query) => {
        const groupIds = await this.store.activeMembershipGroupIds(query.userId);
        if (groupIds.length === 0) return [];
        const groups = await this.store.findMany(groupIds);
        const listable = [...groups.values()]
          .filter((group) => group.status === 'approved')
          .filter((group) => !group.hiddenSections.includes('member_list'))
          .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
          .slice(0, INVITEE_GROUPS_MAX);
        const perGroup = Math.max(1, Math.ceil(query.limit / Math.max(1, listable.length)));
        const pages = await Promise.all(
          listable.map(async (group) => this.store.activeMemberPage(group.id, null, perGroup)),
        );
        const ids = new Set<string>();
        for (const page of pages) {
          for (const id of page) if (id !== query.userId) ids.add(id);
        }
        return [...ids].slice(0, query.limit);
      },
    });
  }
}
