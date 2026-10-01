/**
 * Groups in a Pro Network (P100a · `NET-1`; feature map §27 row 2 "unlimited
 * groups"; ADR-135 §3).
 *
 * **Both owners consent** (PRD §12 q907). Joining a network hands its admins
 * every organizer verb `network.admin` carries at the group (ADR-135 §1), so a
 * network may only *invite*, and the group's **Primary Organizer** —
 * `permission.group.transfer` at the group, the one verb nobody else holds —
 * accepts or declines. An invitation from somebody who already holds that
 * permission at the group joins at once: they are both owners, and asking them
 * twice is ceremony.
 *
 * **One network per group** (q906): the partial unique index
 * `network_groups_one_active_idx` is the guarantee, and the service's own
 * check only gives the refusal a better message. A network holds any number
 * of groups — §27's "unlimited groups" — and joining changes nothing about the
 * group's own `groups.max` count, which is its Primary Organizer's.
 *
 * Every move locks the **network first, then the row** (the P47 order), and
 * re-reads status under both. No notification is sent: the invitation waits
 * in the group's console (its Manage page, TASK-100f), and no template for it is catalogued
 * (q910).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  canTransitionNetworkGroup,
  type GroupNetwork,
  type NetworkGroupStatus,
  type NetworkInvitation,
  type NetworkInvitationList,
  type NetworkMembership,
  type NetworkMembershipList,
  type NetworkStatus,
} from '@jeiger/contracts';
import { DataSource, QueryFailedError, type EntityManager } from 'typeorm';

import { AuditService } from '../../config/audit.service.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { GroupStore } from '../group.store.js';
import {
  GROUP_OWNER_PERMISSION,
  NETWORK_AUDIT_ACTIONS,
  NETWORK_ENTITY_TYPES,
} from './network.constants.js';
import type { NetworkGroupRow, NetworkRow } from './network.entity.js';
import { NetworkRejectedError } from './network.errors.js';
import { NetworkStore } from './network.store.js';

/** A network may gather groups before an administrator approves it, never after it ends. */
const GATHERING: ReadonlySet<NetworkStatus> = new Set(['pending', 'approved']);

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class NetworkGroupsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: NetworkStore,
    private readonly groups: GroupStore,
    private readonly rbac: RbacService,
    private readonly audit: AuditService,
  ) {}

  /* --------------------------------------------------------- the network */

  async invite(
    networkId: string,
    groupId: string,
    actorId: string,
    now = new Date(),
  ): Promise<NetworkMembership> {
    const group = await this.groups.findById(groupId);
    if (group === undefined) throw new NetworkRejectedError('not_found', 'No such group.');
    if (group.status !== 'approved') {
      throw new NetworkRejectedError(
        'group_not_joinable',
        'Only an approved group can join a network.',
      );
    }
    // Asked before any lock: nothing needing a connection runs under one.
    const ownsGroup = await this.rbac.can(actorId, GROUP_OWNER_PERMISSION, groupId);

    const row = await this.inTransaction(async (manager) => {
      const network = await this.store.lock(networkId, manager);
      if (network === undefined) throw new NetworkRejectedError('not_found', 'No such network.');
      if (!GATHERING.has(network.status)) {
        throw new NetworkRejectedError(
          'illegal_transition',
          `A ${network.status} network cannot invite groups.`,
        );
      }
      if ((await this.store.liveMembership(networkId, groupId, manager)) !== undefined) {
        throw new NetworkRejectedError('already_invited', 'That group is already invited or in.');
      }
      await this.assertNotElsewhere(groupId, manager);

      const invited = await this.store.insertMembership(
        { networkId, groupId, invitedBy: actorId, invitedAt: now },
        manager,
      );
      await this.record(actorId, NETWORK_AUDIT_ACTIONS.groupInvite, invited, null, manager);
      if (!ownsGroup) return invited;
      return this.move(invited, 'active', actorId, now, manager);
    });
    return this.membershipView(row);
  }

  /** The network withdraws an invitation or takes a group out. */
  async remove(
    networkId: string,
    groupId: string,
    actorId: string,
    now = new Date(),
  ): Promise<void> {
    await this.inTransaction(async (manager) => {
      const network = await this.store.lock(networkId, manager);
      if (network === undefined) throw new NetworkRejectedError('not_found', 'No such network.');
      const live = await this.store.liveMembership(networkId, groupId, manager);
      if (live === undefined)
        throw new NetworkRejectedError('not_found', 'That group is not in this network.');
      const locked = await this.store.lockMembership(live.id, manager);
      if (locked === undefined)
        throw new NetworkRejectedError('not_found', 'That group is not in this network.');
      await this.move(locked, 'removed', actorId, now, manager);
    });
  }

  async forNetwork(networkId: string): Promise<NetworkMembershipList> {
    const rows = await this.store.membershipsOf(networkId);
    const groups = await this.groups.findMany(rows.map((row) => row.groupId));
    return {
      items: rows.flatMap((row) => {
        const group = groups.get(row.groupId);
        return group === undefined ? [] : [toMembership(row, group)];
      }),
    };
  }

  /* ----------------------------------------------------------- the group */

  async invitationsFor(groupId: string): Promise<NetworkInvitationList> {
    const rows = await this.store.invitationsFor(groupId);
    const networks = await this.store.findMany(rows.map((row) => row.networkId));
    return {
      items: rows.flatMap((row) => {
        const network = networks.get(row.networkId);
        return network === undefined ? [] : [toInvitation(row, network)];
      }),
    };
  }

  /**
   * The network this group is in now (P100f) — what the group console's
   * "leave" control is drawn on. `null` when it is in none.
   */
  async networkOf(groupId: string): Promise<GroupNetwork> {
    const active = await this.store.activeMembershipOfGroup(groupId);
    if (active === undefined) return { membership: null };
    const network = await this.store.findById(active.networkId);
    return { membership: network === undefined ? null : toInvitation(active, network) };
  }

  /** The group's Primary Organizer says yes. */
  async accept(
    groupId: string,
    invitationId: string,
    actorId: string,
    now = new Date(),
  ): Promise<NetworkMembership> {
    return this.answer(groupId, invitationId, 'active', actorId, now);
  }

  /** The group's Primary Organizer says no. */
  async decline(
    groupId: string,
    invitationId: string,
    actorId: string,
    now = new Date(),
  ): Promise<NetworkMembership> {
    return this.answer(groupId, invitationId, 'declined', actorId, now);
  }

  /** The group takes itself out of its network. */
  async leave(groupId: string, actorId: string, now = new Date()): Promise<void> {
    const active = await this.store.activeMembershipOfGroup(groupId);
    if (active === undefined) {
      throw new NetworkRejectedError('not_found', 'This group is not in a network.');
    }
    await this.inTransaction(async (manager) => {
      await this.store.lock(active.networkId, manager);
      const locked = await this.store.lockMembership(active.id, manager);
      if (locked?.status !== 'active') {
        throw new NetworkRejectedError('not_found', 'This group is not in a network.');
      }
      await this.move(locked, 'left', actorId, now, manager);
    });
  }

  /* ------------------------------------------------------------ shared */

  private async answer(
    groupId: string,
    invitationId: string,
    to: 'active' | 'declined',
    actorId: string,
    now: Date,
  ): Promise<NetworkMembership> {
    const invitation = await this.store.membership(invitationId);
    // Scoped to its group: an invitation id under another group is not found.
    if (invitation?.groupId !== groupId) {
      throw new NetworkRejectedError('not_found', 'No such invitation.');
    }
    const row = await this.inTransaction(async (manager) => {
      const network = await this.store.lock(invitation.networkId, manager);
      const locked = await this.store.lockMembership(invitationId, manager);
      if (network === undefined || locked === undefined) {
        throw new NetworkRejectedError('not_found', 'No such invitation.');
      }
      if (locked.status !== 'invited') {
        throw new NetworkRejectedError(
          'illegal_transition',
          'That invitation was already answered.',
        );
      }
      if (to === 'active') {
        if (!GATHERING.has(network.status)) {
          throw new NetworkRejectedError(
            'illegal_transition',
            `A ${network.status} network cannot take groups.`,
          );
        }
        await this.assertNotElsewhere(groupId, manager);
      }
      return this.move(locked, to, actorId, now, manager);
    });
    return this.membershipView(row);
  }

  private async assertNotElsewhere(groupId: string, manager: EntityManager): Promise<void> {
    const elsewhere = await this.store.activeMembershipOfGroup(groupId, manager);
    if (elsewhere !== undefined) {
      throw new NetworkRejectedError(
        'in_other_network',
        'That group is already in a network. It has to leave it first.',
      );
    }
  }

  private async move(
    row: NetworkGroupRow,
    to: NetworkGroupStatus,
    actorId: string,
    now: Date,
    manager: EntityManager,
  ): Promise<NetworkGroupRow> {
    if (!canTransitionNetworkGroup(row.status, to)) {
      throw new NetworkRejectedError(
        'illegal_transition',
        `A group ${row.status} cannot become ${to}.`,
      );
    }
    const moved = await this.store.moveMembership(row.id, row.status, to, actorId, now, manager);
    if (moved === undefined) {
      throw new NetworkRejectedError('illegal_transition', 'That changed while you were looking.');
    }
    await this.record(actorId, NETWORK_AUDIT_ACTIONS.groupMove, moved, row, manager);
    return moved;
  }

  private async record(
    actorId: string,
    action: string,
    after: NetworkGroupRow,
    before: NetworkGroupRow | null,
    manager: EntityManager,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: NETWORK_ENTITY_TYPES.membership,
        entityId: after.id,
        before: before === null ? null : { status: before.status },
        after: { networkId: after.networkId, groupId: after.groupId, status: after.status },
      },
      manager,
    );
  }

  private async membershipView(row: NetworkGroupRow): Promise<NetworkMembership> {
    const group = await this.groups.findById(row.groupId);
    if (group === undefined) throw new NetworkRejectedError('not_found', 'No such group.');
    return toMembership(row, group);
  }

  /** The one-network index is the guarantee; its violation is the same refusal. */
  private async inTransaction<T>(run: (manager: EntityManager) => Promise<T>): Promise<T> {
    try {
      return await this.dataSource.transaction(run);
    } catch (error) {
      if (
        error instanceof QueryFailedError &&
        (error.driverError as { code?: string } | undefined)?.code === UNIQUE_VIOLATION
      ) {
        throw new NetworkRejectedError(
          'in_other_network',
          'That group is already in a network, or already invited to this one.',
        );
      }
      throw error;
    }
  }
}

function toInvitation(row: NetworkGroupRow, network: NetworkRow): NetworkInvitation {
  return {
    id: row.id,
    networkId: network.id,
    networkSlug: network.slug,
    networkName: network.name,
    groupId: row.groupId,
    status: row.status,
    invitedAt: row.invitedAt.toISOString(),
  };
}

function toMembership(
  row: NetworkGroupRow,
  group: {
    readonly slug: string;
    readonly name: string;
    readonly status: NetworkMembership['groupStatus'];
  },
): NetworkMembership {
  return {
    id: row.id,
    networkId: row.networkId,
    groupId: row.groupId,
    groupSlug: group.slug,
    groupName: group.name,
    groupStatus: group.status,
    status: row.status,
    invitedAt: row.invitedAt.toISOString(),
    joinedAt: row.joinedAt?.toISOString() ?? null,
    endedAt: row.endedAt?.toISOString() ?? null,
  };
}
