/**
 * The organization half's registrations into other modules' registries (P101a ·
 * `ADS-3`; ADR-141). Each is injected by nothing and does its work in
 * `onModuleInit` (the `NetworkScopeParents` arrangement).
 *
 * - {@link OrganizationScopeParents} — `RbacScopeParentRegistry`: the
 *   organization and the location groups above a listing, which is how a
 *   business-ladder grant at either reaches it (ADR-141 §1). Only an **active**
 *   organization whose listing is an **active** location is a parent, so a
 *   suspension, a close, a removal or a group edit takes the reach away with no
 *   grant to revoke.
 * - {@link OrganizationDataRightsContributor} — `DataRightsRegistry`: erasure
 *   **retains** the organization and nulls the account on it (a brand does not
 *   end because its founder left); the export lists what the account founded.
 *   P101b: the leads routed to the account keep their rows without it, and
 *   the export lists them (ids, never the lead).
 */

import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

import { DataRightsRegistry } from '../../../infra/data-rights/data-rights.registry.js';
import type { ErasureOutcome } from '../../../infra/data-rights/data-rights.types.js';
import { RbacScopeParentRegistry } from '../../config/rbac/rbac-scope-parent.registry.js';
import { OrganizationStore } from './organization.store.js';
import { LeadRoutingStore } from './routing/lead-routing.store.js';

@Injectable()
export class OrganizationScopeParents implements OnModuleInit {
  constructor(
    private readonly registry: RbacScopeParentRegistry,
    private readonly store: OrganizationStore,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'organization',
      parentsOf: async (scopeId) => this.store.reachingParentsOf(scopeId),
    });
  }
}

/** One lead an organization's rules routed to the account (P101b). */
export interface RoutedLeadExport {
  readonly organizationId: string;
  readonly businessId: string;
  readonly source: string;
  readonly routedAt: string;
}

/** One organization an account founded, as an export renders it. */
export interface FoundedOrganizationExport {
  readonly organizationId: string;
  readonly name: string;
  readonly status: string;
  readonly createdAt: string;
}

@Injectable()
export class OrganizationDataRightsContributor implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: OrganizationStore,
    private readonly routes: LeadRoutingStore,
    private readonly registry: DataRightsRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      name: 'organization',
      erase: async (userId) => this.erase(userId),
      exportFor: async (userId) => this.exportFor(userId),
    });
  }

  /** Idempotent: a second run finds nothing naming the account. */
  private async erase(userId: string): Promise<ErasureOutcome> {
    return this.dataSource.transaction(async (manager) => {
      const founded = await this.store.foundedBy(userId, manager);
      await this.store.forget(userId, manager);
      const routed = await this.routes.forget(userId, manager);
      return { removed: {}, retained: { organizations: founded.length, leadRoutes: routed } };
    });
  }

  private async exportFor(userId: string): Promise<{
    founded: FoundedOrganizationExport[];
    leadsRoutedToYou: RoutedLeadExport[];
  }> {
    const [founded, routed] = await Promise.all([
      this.store.foundedBy(userId),
      this.routes.routesAssignedTo(userId),
    ]);
    return {
      leadsRoutedToYou: routed.map((row) => ({
        organizationId: row.organizationId,
        businessId: row.businessId,
        source: row.source,
        routedAt: row.routedAt.toISOString(),
      })),
      founded: founded.map((row) => ({
        organizationId: row.id,
        name: row.name,
        status: row.status,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }
}
