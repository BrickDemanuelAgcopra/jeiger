/**
 * The membership rules of a saved segment — `group` and `joined_within`
 * (P100e · `NET-1`; ADR-140 §2).
 *
 * Both are about `group_members`, this module's table:
 *
 * - `group` — an active member of **any** of the picked groups. Only a
 *   network's segment has it, and every picked group must be one of the
 *   network's now (`validate`); at resolution a group that has since left the
 *   network simply matches nobody, because the scope is the network as it is.
 * - `joined_within` — the **first** active membership in the scope began in the
 *   last N days: new to the group, or new to the network however many of its
 *   groups they have joined since (q932). A membership with no recorded
 *   `joined_at` is not new.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { SegmentRule, SegmentRuleProblem } from '@jeiger/contracts';

import {
  SegmentRuleRegistry,
  type SegmentRuleResolver,
  type SegmentScope,
} from '../../notification/broadcasts/segments/segment-rule.registry.js';
import { GroupStore } from '../group.store.js';

const DAY_MS = 86_400_000;

@Injectable()
export class GroupSegmentRules implements SegmentRuleResolver, OnModuleInit {
  readonly kinds = ['group', 'joined_within'] as const;

  constructor(
    private readonly registry: SegmentRuleRegistry,
    private readonly store: GroupStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async validate(scope: SegmentScope, rule: SegmentRule): Promise<readonly SegmentRuleProblem[]> {
    if (rule.kind !== 'group') return [];
    const inScope = new Set(scope.groupIds);
    const outside = rule.groupIds.filter((groupId) => !inScope.has(groupId));
    if (outside.length === 0) return [];
    return [
      {
        field: 'groupIds',
        code: 'not_in_network',
        message:
          outside.length === 1
            ? 'One of the groups picked is not one of this network’s.'
            : `${String(outside.length)} of the groups picked are not this network’s.`,
      },
    ];
  }

  async filter(
    scope: SegmentScope,
    rule: SegmentRule,
    userIds: readonly string[],
    now: Date,
  ): Promise<ReadonlySet<string>> {
    switch (rule.kind) {
      case 'group': {
        const inScope = new Set(scope.groupIds);
        const groups = rule.groupIds.filter((groupId) => inScope.has(groupId));
        const rows = await this.store.activeMembershipsAcross(groups, userIds);
        return new Set(rows.map((row) => row.userId));
      }
      case 'joined_within': {
        const since = now.getTime() - rule.days * DAY_MS;
        const rows = await this.store.activeMembershipsAcross(scope.groupIds, userIds);
        return new Set(
          rows
            .filter((row) => row.firstJoinedAt !== null && row.firstJoinedAt.getTime() >= since)
            .map((row) => row.userId),
        );
      }
      default: {
        throw new Error(`The group module does not answer "${rule.kind}".`);
      }
    }
  }
}
