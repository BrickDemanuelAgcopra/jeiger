/**
 * The network half's registrations into other modules' registries (P100a ·
 * `NET-1`; ADR-135). Each is injected by nothing — the `GroupMediaOwnerContributor`
 * arrangement — and does its work in `onModuleInit`.
 *
 * - {@link NetworkScopeParents} — `RbacScopeParentRegistry`: the networks
 *   above a group, which is how a `network.admin` grant reaches the group
 *   (ADR-135 §1). Only an **approved** network whose group is **active** is a
 *   parent, so suspending the network or leaving it takes the reach away with
 *   no grant to revoke.
 * - {@link NetworkMediaOwnerContributor} — `MediaOwnerRegistry` for `network`:
 *   its admins manage the logo and header (`permission.network.manage`), and
 *   anyone sees them once the network is approved.
 * - {@link NetworkDataRightsContributor} — `DataRightsRegistry`: erasure
 *   **retains** the network and nulls the account on it (a network does not end
 *   because its founder left, the group arrangement); the export lists the
 *   networks the account founded.
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { MediaOwnerType } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { RbacScopeParentRegistry } from '../../config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  MediaOwnerRegistry,
  type MediaOwnerContributor,
} from '../../content/media/owners/media-owner.registry.js';
import type { Principal } from '../../identity/identity.types.js';
import { NETWORK_MANAGE } from './network.constants.js';
import { NetworkStore } from './network.store.js';

@Injectable()
export class NetworkScopeParents implements OnModuleInit {
  constructor(
    private readonly registry: RbacScopeParentRegistry,
    private readonly store: NetworkStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'network',
      parentsOf: async (scopeId) => this.store.reachingNetworksOf(scopeId),
    });
  }
}

@Injectable()
export class NetworkMediaOwnerContributor implements MediaOwnerContributor, OnModuleInit {
  readonly ownerType: MediaOwnerType = 'network';

  constructor(
    private readonly registry: MediaOwnerRegistry,
    private readonly rbac: RbacService,
    private readonly store: NetworkStore,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async canManage(principal: Principal, ownerId: string): Promise<boolean> {
    const network = await this.store.findById(ownerId);
    if (network === undefined || network.status === 'closed' || network.status === 'rejected') {
      return false;
    }
    return this.rbac.can(principal.id, NETWORK_MANAGE, ownerId);
  }

  async isVisible(principal: Principal | null, ownerId: string): Promise<boolean> {
    const network = await this.store.findById(ownerId);
    if (network === undefined) return false;
    if (network.status === 'approved') return true;
    return principal !== null && this.rbac.can(principal.id, NETWORK_MANAGE, ownerId);
  }
}

/** One network an account founded, as an export renders it. */
export interface FoundedNetworkExport {
  readonly networkId: string;
  readonly slug: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt: string;
}

@Injectable()
export class NetworkDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: NetworkStore,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'network',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  /** Idempotent: a second run finds nothing naming the account. */
  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const founded = await this.store.foundedBy(userId, manager);
      await this.store.forget(userId, manager);
      return { removed: {}, retained: { networks: founded.length } };
    });
  }

  private async exportFor(userId: string): Promise<{ founded: FoundedNetworkExport[] }> {
    const founded = await this.store.foundedBy(userId);
    return {
      founded: founded.map((row) => ({
        networkId: row.id,
        slug: row.slug,
        name: row.name,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
