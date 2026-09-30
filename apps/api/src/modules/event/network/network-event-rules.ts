/**
 * Network events — an event a Pro Network runs across several of its groups
 * (P100b · `NET-1`, `EVT-1`; feature map §27 "network/cross-group events";
 * ADR-136).
 *
 * One service, because five surfaces need the same answers: the create and
 * publish rules (`EventService`), who may change it and who may see it
 * (`EventAccess`), a group's event list and the search index. Four opinions
 * about what a network event is would be four places for the private-group
 * rule to drift (the P42 lesson `EventAccess` itself exists for).
 *
 * ## The row
 *
 * `events.network_id` and `events.network_group_ids`, the home group first and
 * also `events.group_id`. So a surface that knows nothing of networks and asks
 * only "which group is this event in?" applies the home group's rule — never
 * less private than one of the groups the event runs in.
 *
 * ## Who runs it
 *
 * **The network's admins.** Creating, publishing and editing ask
 * `permission.event.create` / `.edit` **at the network** — the verbs the
 * Network Admin role carries (`rbac.ts`) — and only while the network is
 * approved, so a suspension takes the power away and a reinstatement gives it
 * back (ADR-135's rule, applied to the network's own events). A participating
 * group's own organizers run their group, not the network's event: their grant
 * names one group, and the event spans several. The organizer who created it
 * keeps it, as with every event.
 *
 * Every group must be **active in the network and approved** when the event is
 * created and again when it is published: a group that left, or was suspended,
 * in between is not somewhere the network may still announce an event. After
 * publication the list is what it was (PRD §12 q914): the members of a group
 * that later leaves the network were told about an event they may still attend.
 *
 * ## Who sees it
 *
 * `networkEventAudience` (contracts): the private-group rule per participating
 * group — anybody when one of them is public; when all are private, whoever
 * one of them admits to its own events (its active members and its editors);
 * nobody but the event's editors and hosts while the network is not approved.
 */

import { Inject, Injectable } from '@nestjs/common';
import {
  NETWORK_EVENT_GROUPS_MAX,
  NETWORK_EVENT_GROUPS_MIN,
  NETWORK_EVENT_TYPE,
  networkEventAudience,
  type EventType,
  type NetworkEventAudience,
} from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { GROUP_EVENTS, type GroupEventsPort } from '../../group/group-events.port.js';
import {
  NETWORK_EVENTS,
  type NetworkEventsPort,
} from '../../group/networks/network-events.port.js';
import type { EventRow } from '../entities/event.entity.js';
import { EventRejectedError } from '../event-errors.js';

/** The verbs a network event asks at the network's scope. */
export const NETWORK_EVENT_PERMISSIONS = {
  create: 'permission.event.create',
  edit: 'permission.event.edit',
  host: 'permission.event.host',
} as const;

/** Where a network event runs: its network, its groups, the first the home group. */
export interface NetworkEventPlacement {
  readonly networkId: string;
  readonly groupIds: readonly string[];
}

/** A row that is a network event (P100b onward): both columns set. */
export type NetworkEventRow = EventRow & { networkId: string; networkGroupIds: string[] };

export function isNetworkEvent(row: EventRow): row is NetworkEventRow {
  // Typed rather than compared with null: a row read before the columns
  // existed, or built by hand, must never be mistaken for one.
  return typeof row.networkId === 'string' && Array.isArray(row.networkGroupIds);
}

/** What the create form sends about a network, before it is checked. */
export interface NetworkEventRequest {
  readonly type: EventType;
  readonly groupId?: string | undefined;
  readonly networkId?: string | undefined;
  readonly networkGroupIds?: readonly string[] | undefined;
}

@Injectable()
export class NetworkEventRules {
  constructor(
    private readonly rbac: RbacService,
    @Inject(NETWORK_EVENTS) private readonly networks: NetworkEventsPort,
    @Inject(GROUP_EVENTS) private readonly groups: GroupEventsPort,
  ) {}

  /*
   * -------------------------------------------------------------- creating
   */

  /**
   * The placement a create asks for — `null` for any kind but `network`, which
   * may then name no network at all. Refuses a network event that names no
   * network, fewer than two groups, a group twice, a `groupId` beside its list,
   * or anything {@link assertRunnable} refuses.
   */
  async placementFor(
    userId: string,
    request: NetworkEventRequest,
  ): Promise<NetworkEventPlacement | null> {
    const namesNetwork = request.networkId !== undefined || request.networkGroupIds !== undefined;
    if (request.type !== NETWORK_EVENT_TYPE) {
      if (namesNetwork) {
        throw new EventRejectedError('invalid', 'Only a network event names a network.', {
          field: request.networkId === undefined ? 'networkGroupIds' : 'networkId',
        });
      }
      return null;
    }

    if (request.networkId === undefined) {
      throw new EventRejectedError('invalid', 'A network event names its network.', {
        field: 'networkId',
      });
    }
    if (request.groupId !== undefined) {
      throw new EventRejectedError(
        'invalid',
        'A network event’s group is the first of `networkGroupIds`; send that list alone.',
        { field: 'groupId' },
      );
    }
    const groupIds = request.networkGroupIds ?? [];
    if (groupIds.length < NETWORK_EVENT_GROUPS_MIN || groupIds.length > NETWORK_EVENT_GROUPS_MAX) {
      throw new EventRejectedError(
        'invalid',
        `A network event runs in ${String(NETWORK_EVENT_GROUPS_MIN)} to ` +
          `${String(NETWORK_EVENT_GROUPS_MAX)} of the network’s groups.`,
        { field: 'networkGroupIds' },
      );
    }
    if (new Set(groupIds).size !== groupIds.length) {
      throw new EventRejectedError('invalid', 'A group is listed twice.', {
        field: 'networkGroupIds',
      });
    }

    const placement = { networkId: request.networkId, groupIds: [...groupIds] };
    await this.assertRunnable(userId, placement);
    return placement;
  }

  /**
   * The network is approved, the caller holds `permission.event.create` at it,
   * and every group is active in it and approved — at create, and again at
   * publish.
   */
  async assertRunnable(userId: string, placement: NetworkEventPlacement): Promise<void> {
    const network = await this.networks.contextFor(placement.networkId);
    if (network?.status !== 'approved') {
      throw new EventRejectedError('group_unavailable', 'That network is not accepting events.', {
        field: 'networkId',
      });
    }
    if (!(await this.rbac.can(userId, NETWORK_EVENT_PERMISSIONS.create, placement.networkId))) {
      throw new EventRejectedError(
        'not_permitted',
        'A network event is created by the network’s admins.',
      );
    }

    const [active, contexts] = await Promise.all([
      this.networks.activeGroupIds(placement.networkId),
      this.groups.contextsFor(placement.groupIds),
    ]);
    const inNetwork = new Set(active);
    for (const groupId of placement.groupIds) {
      if (!inNetwork.has(groupId)) {
        throw new EventRejectedError('invalid', 'That group is not in this network.', {
          field: 'networkGroupIds',
          groupId,
        });
      }
      if (contexts.get(groupId)?.status !== 'approved') {
        throw new EventRejectedError('group_unavailable', 'That group is not accepting events.', {
          field: 'networkGroupIds',
          groupId,
        });
      }
    }
  }

  /** The placement a row records. */
  placementOf(row: NetworkEventRow): NetworkEventPlacement {
    return { networkId: row.networkId, groupIds: row.networkGroupIds };
  }

  /*
   * ---------------------------------------------------------------- people
   */

  /** May this account change this network event, other than as its organizer? */
  async mayEdit(userId: string, row: NetworkEventRow): Promise<boolean> {
    const network = await this.networks.contextFor(row.networkId);
    if (network?.status !== 'approved') return false;
    return this.rbac.can(userId, NETWORK_EVENT_PERMISSIONS.edit, row.networkId);
  }

  /**
   * May this viewer see this network event, its editors and hosts aside? The
   * private-group rule per participating group (`networkEventAudience`).
   */
  async mayView(userId: string | null, row: NetworkEventRow): Promise<boolean> {
    const [network, groups] = await Promise.all([
      this.networks.contextFor(row.networkId),
      this.groups.contextsFor(row.networkGroupIds),
    ]);
    const audience = audienceOf(network?.status === 'approved', row.networkGroupIds, groups);
    if (audience === 'everyone') return true;
    if (audience === 'nobody' || userId === null) return false;

    // All approved participating groups are private. Each admits what it admits
    // for its own events — its active members and its editors — and one is enough.
    const approved = row.networkGroupIds.filter((id) => groups.get(id)?.status === 'approved');
    const admitted = await Promise.all(
      approved.map(
        async (groupId) =>
          (await this.groups.isActiveMember(groupId, userId)) ||
          this.rbac.can(userId, NETWORK_EVENT_PERMISSIONS.edit, groupId),
      ),
    );
    return admitted.some(Boolean);
  }

  /**
   * Who each of these network events is visible to, batched — the search
   * index lists the `everyone` ones and a group's event list drops the
   * `nobody` ones. A row that is not a network event is absent.
   */
  async audiencesOf(rows: readonly EventRow[]): Promise<ReadonlyMap<string, NetworkEventAudience>> {
    const networkRows = rows.filter(isNetworkEvent);
    if (networkRows.length === 0) return new Map();
    const [networks, groups] = await Promise.all([
      this.networks.contextsFor(networkRows.map((row) => row.networkId)),
      this.groups.contextsFor(networkRows.flatMap((row) => row.networkGroupIds)),
    ]);
    return new Map(
      networkRows.map((row) => [
        row.id,
        audienceOf(networks.get(row.networkId)?.status === 'approved', row.networkGroupIds, groups),
      ]),
    );
  }

  /**
   * May this account host the event? The Event Host verb at the network, or at
   * one of the groups it runs in (PRD §12 q915) — the group event's rule, with
   * the network and its groups where the one group was.
   */
  async mayHost(hostUserId: string, placement: NetworkEventPlacement): Promise<boolean> {
    for (const scopeId of [placement.networkId, ...placement.groupIds]) {
      // oxlint-disable-next-line no-await-in-loop -- the first yes ends it; most hosts hold the network's
      if (await this.rbac.can(hostUserId, NETWORK_EVENT_PERMISSIONS.host, scopeId)) return true;
    }
    return false;
  }

  /**
   * Who hears about a newly published network event: the active members of
   * its approved groups, **each once**, under the network's name. `null` when
   * the network is gone.
   */
  async announcementFor(
    row: NetworkEventRow,
  ): Promise<{ readonly name: string; readonly memberIds: readonly string[] } | null> {
    const [network, groups] = await Promise.all([
      this.networks.contextFor(row.networkId),
      this.groups.contextsFor(row.networkGroupIds),
    ]);
    if (network === undefined) return null;
    const approved = row.networkGroupIds.filter((id) => groups.get(id)?.status === 'approved');
    const lists = await Promise.all(
      approved.map(async (groupId) => this.groups.activeMemberIds(groupId)),
    );
    return { name: network.name, memberIds: [...new Set(lists.flat())] };
  }
}

function audienceOf(
  networkApproved: boolean,
  groupIds: readonly string[],
  groups: ReadonlyMap<string, { readonly status: string; readonly visibility: string }>,
): NetworkEventAudience {
  return networkEventAudience(
    networkApproved,
    groupIds.map((groupId) => {
      const group = groups.get(groupId);
      return { approved: group?.status === 'approved', isPublic: group?.visibility === 'public' };
    }),
  );
}
