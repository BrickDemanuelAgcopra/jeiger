/**
 * Enterprise lead routing (P101b · `ADS-3`; feature map §27 row 1 "lead
 * routing", Super Admin "routing engine"; ADR-142 §1).
 *
 * **Saving a rule set** (`PUT /organizations/:id/lead-routing`,
 * `@Requires('enterprise.routing')` + `permission.team.manage` at the
 * organization) replaces it whole, after `validateLeadRouting`: every location
 * and group it names is the organization's, and every person it names handles
 * leads across the organization or one of its location groups
 * (`permission.inbox.manage` there — q967). Audited.
 *
 * **Routing a lead** (`route`, called by `LeadRoutingListener` for the three
 * sources) runs with nobody signed in, so every question is asked of the
 * facts, in this order, each answer "no" ending quietly with the listing's
 * inbox working exactly as it did before routing existed:
 *
 * 1. the listing is an **active location of an active organization** — a
 *    location that left is never routed to (nor from);
 * 2. the organization **has a rule set**;
 * 3. `can('enterprise.routing')` on the **founder's** plan — flag, category,
 *    plan — with the listing's categories and country (the q868 arrangement:
 *    the organization bought it, nobody here is its buyer);
 * 4. the lead's facts (its category and the customer's rounded point, from the
 *    owner's `LeadRoutingFactsRegistry` contributor) and who among the named
 *    people **may work this listing's inbox now** (`RbacService.can`) — all
 *    asked **before** the lock (P60);
 * 5. under the rule set's row lock: `routeLead` decides, the route row is
 *    inserted `ON CONFLICT (source, source_id) DO NOTHING` — **a lead is
 *    routed once** — and only a row that was inserted moves a round-robin.
 *
 * After the commit, the person picked is told (`business.lead_routed`,
 * keyed on the route). A rule set edited between step 4 and the lock is
 * applied as saved, and a person it newly names counts as not eligible for
 * this one lead — the fallback still decides.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  haversineMetres,
  leadRoutingCursorKey,
  leadRoutingMembers,
  routeLead,
  validateLeadRouting,
  type LeadRoute,
  type LeadRouteList,
  type LeadRouting,
  type LeadRoutingFacts,
  type LeadRoutingInput,
  type LeadRoutingSource,
} from '@jeiger/contracts';

import { AuditService } from '../../../config/audit.service.js';
import { ConfigStore } from '../../../config/config-store.service.js';
import { RbacService } from '../../../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../../../entitlement/can/entitlement-resolver.service.js';
import { NotificationsService } from '../../../notification/notifications.service.js';
import {
  SERVICE_PROVIDERS,
  type ServiceProviderFacts,
  type ServiceProvidersPort,
} from '../../service-providers/service-providers.port.js';
import {
  ORGANIZATION_AUDIT_ACTIONS,
  ORGANIZATION_ENTITY_TYPES,
} from '../organization.constants.js';
import { OrganizationRejectedError } from '../organization.errors.js';
import { OrganizationStore } from '../organization.store.js';
import { LeadRoutingFactsRegistry, type LeadSourceFacts } from './lead-routing-facts.registry.js';
import { LeadRoutingStore, type LeadRouteRow, type LeadRoutingRow } from './lead-routing.store.js';

/** Who may handle a lead at a listing — the inbox's own permission (`INB-1`). */
export const LEAD_HANDLER_PERMISSION = 'permission.inbox.manage';

/** How a lead's source reads in the notice ("A new {{source}} …"). */
const SOURCE_WORDS: Readonly<Record<LeadRoutingSource, string>> = {
  service_lead: 'quote request',
  receptionist_message: 'call message',
  inbox_thread: 'conversation',
};

export type RouteOutcome =
  | { readonly outcome: 'routed'; readonly route: LeadRouteRow }
  | { readonly outcome: 'duplicate' }
  | {
      readonly outcome: 'skipped';
      readonly reason: 'not_a_location' | 'no_rules' | 'not_entitled';
    };

export function toLeadRoute(row: LeadRouteRow): LeadRoute {
  return {
    id: row.id,
    source: row.source,
    sourceId: row.sourceId,
    businessId: row.businessId,
    ruleIndex: row.ruleIndex,
    ruleName: row.ruleName,
    assigneeUserId: row.assigneeUserId,
    routedAt: row.routedAt.toISOString(),
  };
}

@Injectable()
export class LeadRoutingService {
  private readonly logger = new Logger(LeadRoutingService.name);

  constructor(
    private readonly store: LeadRoutingStore,
    private readonly organizations: OrganizationStore,
    private readonly facts: LeadRoutingFactsRegistry,
    private readonly rbac: RbacService,
    private readonly entitlements: EntitlementResolver,
    private readonly notifications: NotificationsService,
    private readonly config: ConfigStore,
    private readonly audit: AuditService,
    @Inject(SERVICE_PROVIDERS) private readonly listings: ServiceProvidersPort,
  ) {}

  /* ---------------------------------------------------------- the rule set */

  async read(organizationId: string): Promise<LeadRouting> {
    await this.requireOrganization(organizationId);
    const row = await this.store.routingOf(organizationId);
    return this.toRouting(organizationId, row);
  }

  async save(
    organizationId: string,
    input: LeadRoutingInput,
    actorId: string,
  ): Promise<LeadRouting> {
    const organization = await this.requireOrganization(organizationId);
    if (organization.status !== 'active') {
      throw new OrganizationRejectedError('not_active', 'The organization is not active.');
    }
    const [locations, groups, maxRules] = await Promise.all([
      this.organizations.locationsOf(organizationId, true),
      this.organizations.groupsOf(organizationId),
      this.config.get('enterprise.routing_max_rules'),
    ]);
    const groupIds = groups.map((group) => group.id);
    const memberIds = await this.handlersAmong(leadRoutingMembers(input), [
      organizationId,
      ...groupIds,
    ]);
    const problems = validateLeadRouting(input, {
      maxRules,
      locationIds: new Set(locations.map((location) => location.businessId)),
      groupIds: new Set(groupIds),
      memberIds,
    });
    if (problems.length > 0) {
      throw new OrganizationRejectedError('invalid', 'The rule set cannot be saved.', {
        fieldErrors: problems,
      });
    }

    const saved = await this.store.transaction(async (manager) => {
      await this.organizations.lock(organizationId, manager);
      const before = await this.store.routingOf(organizationId, manager);
      const row = await this.store.saveRouting(
        organizationId,
        input.rules,
        input.fallback,
        actorId,
        manager,
      );
      await this.audit.record(
        {
          actorId,
          action: ORGANIZATION_AUDIT_ACTIONS.routingSave,
          entityType: ORGANIZATION_ENTITY_TYPES.organization,
          entityId: organizationId,
          before: before === null ? null : { rules: before.rules, fallback: before.fallback },
          after: { rules: row.rules, fallback: row.fallback },
        },
        manager,
      );
      return row;
    });
    return this.toRouting(organizationId, saved);
  }

  async routes(
    organizationId: string,
    cursor: string | undefined,
    limit: number,
  ): Promise<LeadRouteList> {
    await this.requireOrganization(organizationId);
    const rows = await this.store.routesOf(organizationId, cursorOf(cursor), limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      items: page.map(toLeadRoute),
      nextCursor:
        rows.length > limit && last !== undefined
          ? `${String(last.routedAt.getTime())}.${last.id}`
          : null,
    };
  }

  /* -------------------------------------------------------------- routing */

  /**
   * Route one lead that reached `businessId`. Idempotent on `(source,
   * sourceId)`. Throws only on a database failure, so the bus redelivers.
   */
  async route(
    source: LeadRoutingSource,
    sourceId: string,
    businessId: string,
    now = new Date(),
  ): Promise<RouteOutcome> {
    const organizationId = await this.organizations.activeOrganizationOfBusiness(businessId);
    if (organizationId === null) return { outcome: 'skipped', reason: 'not_a_location' };
    const routing = await this.store.routingOf(organizationId);
    if (routing === null) return { outcome: 'skipped', reason: 'no_rules' };
    if ((await this.store.routeOf(source, sourceId)) !== null) return { outcome: 'duplicate' };

    const organization = await this.organizations.findById(organizationId);
    const listing = (await this.listings.describe([businessId])).get(businessId);
    if (
      organization?.ownerUserId == null ||
      !(await this.entitled(organization.ownerUserId, listing))
    ) {
      return { outcome: 'skipped', reason: 'not_entitled' };
    }

    const leadFacts = await this.factsOf(source, sourceId, businessId);
    const groups = await this.organizations.groupIdsOfBusinesses(organizationId, [businessId]);
    const facts: LeadRoutingFacts = {
      businessId,
      groupIds: groups.get(businessId) ?? [],
      categoryPath: leadFacts?.categoryPath ?? null,
      distanceKm:
        leadFacts?.point == null || listing?.coordinates == null
          ? null
          : haversineMetres(listing.coordinates, leadFacts.point) / 1_000,
    };
    const eligible = await this.eligibleAt(leadRoutingMembers(routing), businessId);

    const routed = await this.store.transaction(async (manager) => {
      const locked = await this.store.routingOf(organizationId, manager, true);
      if (locked === null) return null;
      const decision = routeLead(
        { rules: locked.rules, fallback: locked.fallback },
        facts,
        (userId) => eligible.has(userId),
        locked.cursors,
      );
      const row = await this.store.insertRoute(
        {
          organizationId,
          source,
          sourceId,
          businessId,
          ruleIndex: decision.ruleIndex,
          ruleName:
            decision.ruleIndex === null ? null : (locked.rules[decision.ruleIndex]?.name ?? null),
          assigneeUserId: decision.assigneeUserId,
          routedAt: now,
        },
        manager,
      );
      if (row === null) return 'duplicate' as const;
      const key = leadRoutingCursorKey(decision.ruleIndex);
      if (decision.cursors[key] !== locked.cursors[key]) {
        await this.store.setCursors(organizationId, decision.cursors, manager);
      }
      return row;
    });
    if (routed === null) return { outcome: 'skipped', reason: 'no_rules' };
    if (routed === 'duplicate') return { outcome: 'duplicate' };

    await this.tell(routed, organization.name, listing?.name ?? '');
    return { outcome: 'routed', route: routed };
  }

  /* -------------------------------------------------------------- helpers */

  private async requireOrganization(organizationId: string) {
    const organization = await this.organizations.findById(organizationId);
    if (organization === undefined) {
      throw new OrganizationRejectedError('not_found', 'No such organization.');
    }
    return organization;
  }

  private toRouting(organizationId: string, row: LeadRoutingRow | null): LeadRouting {
    return {
      organizationId,
      rules: row?.rules ?? [],
      fallback: row?.fallback ?? { kind: 'location_team' },
      updatedAt: row?.updatedAt.toISOString() ?? null,
    };
  }

  /** `can('enterprise.routing')` on the founder's plan. A throw is a "no". */
  private async entitled(
    ownerUserId: string,
    listing: ServiceProviderFacts | undefined,
  ): Promise<boolean> {
    try {
      const roles = await this.rbac.rolesOf(ownerUserId);
      const decision = await this.entitlements.can(
        {
          userId: ownerUserId,
          audience: 'business',
          roles,
          categoryIds: listing?.categoryIds ?? [],
          ...(listing?.country == null ? {} : { country: listing.country }),
        },
        'enterprise.routing',
        { consume: false },
      );
      return decision.allowed;
    } catch (error) {
      this.logger.warn(
        `could not ask can('enterprise.routing') of ${ownerUserId}; not routed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /** The owner's facts about the lead; a missing contributor or a throw is "unknown". */
  private async factsOf(
    source: LeadRoutingSource,
    sourceId: string,
    businessId: string,
  ): Promise<LeadSourceFacts | null> {
    const contributor = this.facts.get(source);
    if (contributor === undefined) return null;
    try {
      const facts = await contributor.factsOf(sourceId);
      return facts?.businessId === businessId ? facts : null;
    } catch (error) {
      this.logger.warn(
        `${source} ${sourceId}: facts unavailable, routed without them: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return null;
    }
  }

  /** Who among `userIds` may work this listing's inbox now. A failed check is a "no". */
  private async eligibleAt(userIds: readonly string[], businessId: string): Promise<Set<string>> {
    const answers = await Promise.all(
      userIds.map(async (userId) => {
        try {
          return (await this.rbac.can(userId, LEAD_HANDLER_PERMISSION, businessId)) ? userId : null;
        } catch {
          return null;
        }
      }),
    );
    return new Set(answers.filter((userId): userId is string => userId !== null));
  }

  /** Who among `userIds` holds the handler permission at one of `scopeIds`. */
  private async handlersAmong(
    userIds: readonly string[],
    scopeIds: readonly string[],
  ): Promise<Set<string>> {
    const answers = await Promise.all(
      userIds.map(async (userId) => {
        for (const scopeId of scopeIds) {
          // oxlint-disable-next-line no-await-in-loop -- stops at the first scope that answers yes.
          if (await this.rbac.can(userId, LEAD_HANDLER_PERMISSION, scopeId)) return userId;
        }
        return null;
      }),
    );
    return new Set(answers.filter((userId): userId is string => userId !== null));
  }

  /** The person picked hears about it once. Never fails the routing. */
  private async tell(row: LeadRouteRow, organizationName: string, businessName: string) {
    if (row.assigneeUserId === null) return;
    try {
      await this.notifications.trigger({
        templateKey: 'business.lead_routed',
        recipients: [{ userId: row.assigneeUserId }],
        variables: {
          organizationName,
          businessName,
          businessId: row.businessId,
          source: SOURCE_WORDS[row.source],
          ruleName: row.ruleName ?? '',
        },
        idempotencyKey: `lead-route:${row.id}`,
      });
    } catch (error) {
      this.logger.error(
        `route ${row.id}: could not tell the assignee: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function cursorOf(cursor: string | undefined): { at: Date; id: string } | null {
  if (cursor === undefined) return null;
  const index = cursor.indexOf('.');
  if (index === -1) return null;
  const at = new Date(Number(cursor.slice(0, index)));
  const id = cursor.slice(index + 1);
  return Number.isNaN(at.getTime()) || !UUID.test(id) ? null : { at, id };
}
