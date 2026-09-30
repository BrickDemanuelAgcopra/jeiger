/**
 * An in-memory `NetworkStore` for the Pro Networks suites (P100a · `NET-1`).
 *
 * It keeps the two rules the migration's partial unique indexes hold — one
 * active network per group, one live row per network and group — and throws a
 * `unique_violation`-shaped `QueryFailedError` when a write would break them,
 * so a service's own checks and its fallback are both exercised.
 * `reachingNetworksOf` is the SQL's rule written out: active in an approved
 * network.
 */

import { randomUUID } from 'node:crypto';

import {
  REACHING_NETWORK_STATUSES,
  type NetworkGroupStatus,
  type NetworkStatus,
} from '@jeiger/contracts';
import { QueryFailedError } from 'typeorm';

import {
  NetworkGroupRow,
  NetworkRow,
} from '../../../../src/modules/group/networks/network.entity.js';
import type { NewNetwork } from '../../../../src/modules/group/networks/network.store.js';

export const NETWORK = 'eeeeeeee-0000-4000-8000-000000000001';
export const OTHER_NETWORK = 'eeeeeeee-0000-4000-8000-000000000002';

export function networkRow(overrides: Partial<NetworkRow> = {}): NetworkRow {
  return Object.assign(new NetworkRow(), {
    id: NETWORK,
    slug: 'hikers',
    name: 'Hikers United',
    description: null,
    status: 'approved' as NetworkStatus,
    websiteUrl: null,
    socialLinks: [],
    logoMediaId: null,
    headerMediaId: null,
    ownerUserId: null,
    createdBy: null,
    decidedBy: null,
    decidedAt: null,
    decisionNote: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    updatedAt: new Date('2026-09-01T00:00:00Z'),
    ...overrides,
  });
}

/** The statuses the live-pair index covers. */
const live = (status: NetworkGroupStatus): boolean => status === 'invited' || status === 'active';

function uniqueViolation(): QueryFailedError {
  const error = new QueryFailedError('INSERT', [], new Error('duplicate key'));
  Object.assign(error, { driverError: { code: '23505' } });
  return error;
}

export class FakeNetworkStore {
  readonly networkRows = new Map<string, NetworkRow>();
  readonly membershipRows = new Map<string, NetworkGroupRow>();
  readonly forgotten: string[] = [];

  seedNetwork(row: NetworkRow = networkRow()): NetworkRow {
    this.networkRows.set(row.id, row);
    return row;
  }

  seedMembership(
    networkId: string,
    groupId: string,
    status: NetworkGroupStatus = 'active',
  ): NetworkGroupRow {
    const row = Object.assign(new NetworkGroupRow(), {
      id: randomUUID(),
      networkId,
      groupId,
      status,
      invitedBy: null,
      decidedBy: null,
      invitedAt: new Date('2026-09-02T00:00:00Z'),
      joinedAt: status === 'invited' ? null : new Date('2026-09-02T00:00:00Z'),
      endedAt: ['invited', 'active'].includes(status) ? null : new Date('2026-09-03T00:00:00Z'),
    });
    this.assertUnique(row);
    this.membershipRows.set(row.id, row);
    return row;
  }

  /* --------------------------------------------------------- networks */

  async findById(id: string): Promise<NetworkRow | undefined> {
    return this.networkRows.get(id);
  }

  async findBySlug(slug: string): Promise<NetworkRow | undefined> {
    return [...this.networkRows.values()].find((row) => row.slug === slug);
  }

  async findMany(ids: readonly string[]): Promise<Map<string, NetworkRow>> {
    return new Map(
      ids.flatMap((id) => {
        const row = this.networkRows.get(id);
        return row === undefined ? [] : [[id, row] as const];
      }),
    );
  }

  async lock(id: string): Promise<NetworkRow | undefined> {
    return this.networkRows.get(id);
  }

  async slugTaken(slug: string, exceptId?: string): Promise<boolean> {
    return [...this.networkRows.values()].some((row) => row.slug === slug && row.id !== exceptId);
  }

  async insert(row: NewNetwork): Promise<NetworkRow> {
    if (await this.slugTaken(row.slug)) throw uniqueViolation();
    const created = networkRow({ ...row, id: randomUUID(), status: 'pending' });
    this.networkRows.set(created.id, created);
    return created;
  }

  async update(id: string, patch: Partial<NetworkRow>): Promise<NetworkRow> {
    const row = this.networkRows.get(id);
    if (row === undefined) throw new Error(`no network ${id}`);
    const updated = Object.assign(new NetworkRow(), row, patch, { updatedAt: new Date() });
    this.networkRows.set(id, updated);
    return updated;
  }

  async list(status: NetworkStatus | undefined): Promise<{ rows: NetworkRow[]; nextCursor: null }> {
    return {
      rows: [...this.networkRows.values()].filter(
        (row) => status === undefined || row.status === status,
      ),
      nextCursor: null,
    };
  }

  /* --------------------------------------------------- memberships */

  async membership(id: string): Promise<NetworkGroupRow | undefined> {
    return this.membershipRows.get(id);
  }

  async lockMembership(id: string): Promise<NetworkGroupRow | undefined> {
    return this.membershipRows.get(id);
  }

  async liveMembership(networkId: string, groupId: string): Promise<NetworkGroupRow | undefined> {
    return [...this.membershipRows.values()].find(
      (row) =>
        row.networkId === networkId &&
        row.groupId === groupId &&
        (row.status === 'invited' || row.status === 'active'),
    );
  }

  async activeMembershipOfGroup(groupId: string): Promise<NetworkGroupRow | undefined> {
    return [...this.membershipRows.values()].find(
      (row) => row.groupId === groupId && row.status === 'active',
    );
  }

  async membershipsOf(
    networkId: string,
    statuses?: readonly NetworkGroupStatus[],
  ): Promise<NetworkGroupRow[]> {
    return [...this.membershipRows.values()].filter(
      (row) => row.networkId === networkId && (statuses?.includes(row.status) ?? true),
    );
  }

  async invitationsFor(groupId: string): Promise<NetworkGroupRow[]> {
    return [...this.membershipRows.values()].filter(
      (row) => row.groupId === groupId && row.status === 'invited',
    );
  }

  async activeGroupCounts(networkIds: readonly string[]): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const row of this.membershipRows.values()) {
      if (row.status === 'active' && networkIds.includes(row.networkId)) {
        counts.set(row.networkId, (counts.get(row.networkId) ?? 0) + 1);
      }
    }
    return counts;
  }

  async insertMembership(row: {
    networkId: string;
    groupId: string;
    invitedBy: string | null;
    invitedAt: Date;
  }): Promise<NetworkGroupRow> {
    const created = Object.assign(new NetworkGroupRow(), {
      ...row,
      id: randomUUID(),
      status: 'invited' as NetworkGroupStatus,
      decidedBy: null,
      joinedAt: null,
      endedAt: null,
    });
    this.assertUnique(created);
    this.membershipRows.set(created.id, created);
    return created;
  }

  async moveMembership(
    id: string,
    from: NetworkGroupStatus,
    to: NetworkGroupStatus,
    decidedBy: string,
    at: Date,
  ): Promise<NetworkGroupRow | undefined> {
    const row = this.membershipRows.get(id);
    if (row?.status !== from) return undefined;
    const moved = Object.assign(new NetworkGroupRow(), row, {
      status: to,
      decidedBy,
      joinedAt: to === 'active' ? at : row.joinedAt,
      endedAt: to === 'invited' || to === 'active' ? null : at,
    });
    this.assertUnique(moved, id);
    this.membershipRows.set(id, moved);
    return moved;
  }

  async endLiveMemberships(networkId: string, decidedBy: string, at: Date): Promise<number> {
    let ended = 0;
    for (const [id, row] of this.membershipRows) {
      if (row.networkId === networkId && (row.status === 'invited' || row.status === 'active')) {
        this.membershipRows.set(
          id,
          Object.assign(new NetworkGroupRow(), row, { status: 'removed', decidedBy, endedAt: at }),
        );
        ended += 1;
      }
    }
    return ended;
  }

  /* ------------------------------------------------------ parents */

  async reachingNetworksOf(scopeId: string): Promise<string[]> {
    return [...this.membershipRows.values()]
      .filter((row) => row.groupId === scopeId && row.status === 'active')
      .filter((row) => {
        const network = this.networkRows.get(row.networkId);
        return network !== undefined && REACHING_NETWORK_STATUSES.includes(network.status);
      })
      .map((row) => row.networkId);
  }

  /* ------------------------------------------------------ erasure */

  async foundedBy(userId: string): Promise<NetworkRow[]> {
    return [...this.networkRows.values()].filter((row) => row.ownerUserId === userId);
  }

  async forget(userId: string): Promise<void> {
    this.forgotten.push(userId);
    for (const [id, row] of this.networkRows) {
      this.networkRows.set(
        id,
        Object.assign(new NetworkRow(), row, {
          ownerUserId: row.ownerUserId === userId ? null : row.ownerUserId,
          createdBy: row.createdBy === userId ? null : row.createdBy,
          decidedBy: row.decidedBy === userId ? null : row.decidedBy,
        }),
      );
    }
  }

  /** The two partial unique indexes of `1789009400000-CreateProNetworks`. */
  private assertUnique(candidate: NetworkGroupRow, exceptId?: string): void {
    const others = [...this.membershipRows.values()].filter((row) => row.id !== exceptId);
    if (
      candidate.status === 'active' &&
      others.some((row) => row.groupId === candidate.groupId && row.status === 'active')
    ) {
      throw uniqueViolation();
    }
    if (
      live(candidate.status) &&
      others.some(
        (row) =>
          row.networkId === candidate.networkId &&
          row.groupId === candidate.groupId &&
          live(row.status),
      )
    ) {
      throw uniqueViolation();
    }
  }
}
