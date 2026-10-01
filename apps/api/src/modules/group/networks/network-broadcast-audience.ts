/**
 * The `network` subject of organizer broadcasts — §32's "network broadcast"
 * and §27's "cross-group messaging" (P100b · `NET-1`, `NOT-1`; PRD §12 q690;
 * ADR-136).
 *
 * A network answers the group's two audiences: `members` — every active member
 * of a group that is active in the network and itself approved, **each person
 * once** however many of those groups they belong to — and a custom segment
 * drawn from the same people. Only an approved network can be addressed: a
 * pending one is nobody's to hear from yet, and a suspended or closed one is
 * the decision taking effect.
 *
 * Who may broadcast is `permission.group.broadcast` **at the network**, the
 * verb the Network Admin role already carries (`rbac.ts`); a group's own
 * organizers hold it at their group, not at the network, so they reach their
 * group and not its neighbours. The export's own columns are how many of the
 * network's groups somebody is in and when they first joined one.
 *
 * The throttle needs nothing: `broadcast.subject_limit` counts per subject, so
 * a network's members hear from the network at most so often, and each of its
 * groups keeps its own window.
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
import { GROUP_BROADCAST_PERMISSION } from '../broadcasts/group-broadcast-audience.js';
import { NetworkStore } from './network.store.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

@Injectable()
export class NetworkBroadcastAudience implements BroadcastAudienceSource, OnModuleInit {
  readonly subjectType = 'network' as const;
  readonly exportColumns = ['group_count', 'joined_at'] as const;

  constructor(
    private readonly registry: BroadcastAudienceRegistry,
    private readonly store: NetworkStore,
    private readonly rbac: RbacService,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async describe(networkId: string): Promise<BroadcastSubjectDescription | null> {
    if (!UUID.test(networkId)) return null;
    const network = await this.store.findById(networkId);
    return network?.status === 'approved' ? { name: network.name } : null;
  }

  async mayBroadcast(userId: string, networkId: string): Promise<boolean> {
    return this.rbac.can(userId, GROUP_BROADCAST_PERMISSION, networkId);
  }

  async count(networkId: string, audience: BroadcastRuleAudience): Promise<number> {
    assertMembers(audience);
    return this.store.audienceCount(networkId);
  }

  async page(
    networkId: string,
    audience: BroadcastRuleAudience,
    cursor: string | null,
    limit: number,
  ): Promise<BroadcastAudiencePage> {
    assertMembers(audience);
    const userIds = await this.store.audiencePage(networkId, cursor, limit);
    return {
      userIds,
      nextCursor: userIds.length < limit ? null : (userIds.at(-1) ?? null),
    };
  }

  async among(networkId: string, userIds: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.store.audienceAmong(networkId, userIds);
    return new Set(rows.map((row) => row.userId));
  }

  async exportCells(
    networkId: string,
    userIds: readonly string[],
  ): Promise<ReadonlyMap<string, readonly (string | number | null)[]>> {
    const rows = await this.store.audienceAmong(networkId, userIds);
    return new Map(
      rows.map((row) => [row.userId, [row.groupCount, row.joinedAt?.toISOString() ?? null]]),
    );
  }

  /** P100e: a network's segment is asked within its active, approved groups. */
  async segmentScope(networkId: string): Promise<readonly string[]> {
    return this.store.audienceGroupIds(networkId);
  }
}

/** The service never asks a network for an event audience; a caller that did is a bug. */
function assertMembers(audience: BroadcastRuleAudience): void {
  if (audience !== 'members') {
    throw new Error(`A network has no "${audience}" audience.`);
  }
}
