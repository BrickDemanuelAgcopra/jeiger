/* oxlint-disable no-await-in-loop -- both loops in `erase` run inside one
   `EntityManager`, and a transaction's manager is one connection: issuing its
   statements concurrently through `Promise.all` would interleave them on that
   connection, which is the one thing TypeORM's transaction API does not
   support. They are also small — the groups one person is actively a member of,
   and the groups they run — and sequential ordering is what keeps the audit
   trail readable in one direction. */
/**
 * What this module erases and exports for one person (`AUTH-6`, `GRP-2`).
 *
 * Two tables, two different honest answers, and the split is the whole content
 * of this file.
 *
 * ## `group_members` is **deleted**
 *
 * A membership row names an account, records the answers they typed on a join
 * form and says when they were last active in a community. That is personal
 * data about a person, not a record about the group — closer to
 * `product_action_log` than to a business listing — so erasure removes it.
 *
 * The group's `member_count` is decremented for every `active` row that goes,
 * in the same transaction, or the number left behind would count somebody who
 * no longer exists and every search document would carry it.
 *
 * ## `groups` is **released, not deleted**
 *
 * A group is a community with other people in it. Deleting somebody's account
 * must not delete the walking club forty other people belong to, and it must
 * not silently hand it to nobody either. So the row survives with
 * `primary_organizer_id` and `created_by` set to null, and it is reported under
 * `retained` rather than `removed` — the distinction `ErasureOutcome.retained`
 * was added for in P19, whose business listings are released the same way
 * (ADR-026).
 *
 * A group left ownerless is recoverable: `POST /admin/groups/:groupId/transfer`
 * is §10's "force transfer" and exists for exactly this. What it is not is
 * *hidden* — an ownerless approved group stays live, because its members did
 * not leave.
 *
 * **The organizer's role grant goes with the account, not with this
 * contributor.** `RbacService.deleteAllFor` already removes every `user_roles`
 * row an erased account holds, including `group.primary_organizer`, so
 * duplicating it here would be a second answer to one question.
 *
 * ## Why this module has to be in `api-worker.module.ts`
 *
 * CLAUDE.md states the failure exactly: "a module absent from
 * `api-worker.module.ts` is a module whose rows survive an erasure, silently".
 * `DataRightsRegistry` is built from whatever the *process* instantiated, and
 * the erasure job runs in `api-worker`.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../infra/data-rights/data-rights.types.js';
import { GroupStore } from './group.store.js';

/** One membership, as an export renders it. */
export interface GroupMembershipExport {
  readonly groupId: string;
  readonly status: string;
  readonly customTitle: string | null;
  /** The answers this person gave, as they gave them. */
  readonly answers: Record<string, string>;
  readonly joinedAt: string | null;
  readonly lastActiveAt: string | null;
  readonly createdAt: string;
}

/** One group this person runs, as an export renders it. */
export interface OrganizedGroupExport {
  readonly groupId: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt: string;
}

export interface GroupExportSection {
  readonly memberships: GroupMembershipExport[];
  readonly organizedGroups: OrganizedGroupExport[];
}

@Injectable()
export class GroupDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: GroupStore,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'group',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  /**
   * Idempotent by construction: a second run finds no memberships, deletes
   * nothing and reports zero, and the release is an `UPDATE` to a state the row
   * is already in.
   */
  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.dataSource.transaction(async (manager) => {
      /*
       * Read the `active` rows *before* deleting them, so the count decrements
       * are the right ones. Doing it the other way round would leave the number
       * counting people who are gone, on every group and in every search
       * document.
       */
      const memberships = await this.store.membershipsOf(userId, manager);
      const active = memberships.filter((row) => row.status === 'active');

      const removedGroupIds = await this.store.deleteMembershipsFor(userId, manager);
      for (const membership of active) {
        await this.store.bumpMemberCount(membership.groupId, -1, manager);
      }

      const owned = await this.store.ownedBy(userId, manager);
      for (const group of owned) {
        await this.store.update(group.id, { primaryOrganizerId: null, createdBy: null }, manager);
      }

      return {
        removed: { group_members: removedGroupIds.length },
        retained: { groups: owned.length },
      };
    });
  }

  private async exportFor(userId: string): Promise<GroupExportSection> {
    const [memberships, owned] = await Promise.all([
      this.store.membershipsOf(userId),
      this.store.ownedBy(userId),
    ]);

    return {
      memberships: memberships.map((row) => ({
        groupId: row.groupId,
        status: row.status,
        customTitle: row.customTitle,
        answers: { ...row.answers },
        joinedAt: row.joinedAt?.toISOString() ?? null,
        lastActiveAt: row.lastActiveAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      })),
      organizedGroups: owned.map((row) => ({
        groupId: row.id,
        slug: row.slug,
        name: row.name,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
