/**
 * May this owner hold public-API credentials at all? (P91 · ADR-118 §3; P100h ·
 * ADR-138.)
 *
 * **A business.** `api.access` is a **business** capability in feature map §29's
 * matrix, so it is asked of the listing **owner's** `business` plan, with the
 * listing's categories and country — `RestaurantCapabilities`' shape (P81). An
 * unclaimed or unpublished listing has no owner whose plan could sell anything,
 * so it is `plan`.
 *
 * **A Pro Network** (P100h, PRD §12 q922). A network has no listing and its
 * founder no `business` audience (q543), so it is asked of the network's
 * **founder's** `organizer` plan — the q917 arrangement for its sponsors, with
 * `audience: 'organizer'` named explicitly (the P82a rule). Only an `approved`
 * network may hold or use credentials; a pending or suspended one, an unknown
 * one, or one whose founder's account was erased is `plan`. A network has no
 * country, so no `geo` step narrows it.
 *
 * Either way it is asked with `consume: false`: `@Requires` would spend one
 * unit of the `quota` cell per request, which would make the cell a count of
 * applications created, and what that cell's number means is PRD §12 q746.
 * Calls are metered against the API **tier** and billed as overage (`MON-3`),
 * never refused by a second counter.
 *
 * Asked at every credential write **and** on every call — a plan can lapse while
 * a key sits in somebody's server — with the answer reused for
 * `ACCESS_CACHE_SECONDS` (PDD §20: an entitlement change is seen within a
 * minute). Every failure is a denial.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { DenyReason } from '@jeiger/contracts';

import { InjectRedis } from '../../../../infra/redis/redis.decorators.js';
import {
  SERVICE_PROVIDERS,
  type ServiceProvidersPort,
} from '../../../business/service-providers/service-providers.port.js';
import { RbacService } from '../../../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../../../entitlement/can/entitlement-resolver.service.js';
import type { EntitlementContext } from '../../../entitlement/can/entitlement-context.js';
import {
  NETWORK_API_OWNERS,
  type NetworkApiOwnersPort,
} from '../../../group/networks/network-api-owners.port.js';
import { ACCESS_CACHE_SECONDS, redisKeys } from '../public-api.constants.js';
import { ownerKey } from '../public-api.owner.js';
import type { ApiOwner, PublicApiRedis } from '../public-api.types.js';

export type ApiAccess =
  | { readonly allowed: true; readonly country: string | null }
  | { readonly allowed: false; readonly reason: DenyReason; readonly upgradePath?: string };

const NO_PLAN: ApiAccess = { allowed: false, reason: 'plan' };

@Injectable()
export class ApiAccessService {
  private readonly logger = new Logger(ApiAccessService.name);

  constructor(
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
    @Inject(NETWORK_API_OWNERS) private readonly networks: NetworkApiOwnersPort,
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
    @InjectRedis('cache') private readonly redis: PublicApiRedis,
  ) {}

  /** The decision, fresh — for the credential writes. */
  async decide(owner: ApiOwner): Promise<ApiAccess> {
    try {
      return owner.type === 'business'
        ? await this.decideForBusiness(owner.id)
        : await this.decideForNetwork(owner.id);
    } catch (error) {
      this.logger.error(
        `could not ask can('api.access') for ${ownerKey(owner)}; treated as not allowed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return NO_PLAN;
    }
  }

  /** The decision, reused for up to a minute — for the gateway, which asks on every call. */
  async cached(owner: ApiOwner): Promise<ApiAccess> {
    const key = redisKeys.access(owner);
    try {
      const hit = await this.redis.get(key);
      if (hit !== null) return JSON.parse(hit) as ApiAccess;
    } catch {
      // A cache that cannot be read is a cache miss, not a refusal.
    }
    const decision = await this.decide(owner);
    try {
      await this.redis.set(key, JSON.stringify(decision), 'EX', ACCESS_CACHE_SECONDS);
    } catch {
      // Not caching is only slower.
    }
    return decision;
  }

  /** A credential write changes nothing about access, but a portal read after a plan change should not wait a minute. */
  async forget(owner: ApiOwner): Promise<void> {
    try {
      await this.redis.del(redisKeys.access(owner));
    } catch {
      // Expires by itself.
    }
  }

  private async decideForBusiness(businessId: string): Promise<ApiAccess> {
    const facts = (await this.providers.describe([businessId])).get(businessId);
    if (facts === undefined || !facts.published || facts.ownerUserId === null) return NO_PLAN;
    return this.ask(
      {
        userId: facts.ownerUserId,
        audience: 'business',
        roles: await this.rbac.rolesOf(facts.ownerUserId),
        categoryIds: facts.categoryIds,
        ...(facts.country === null ? {} : { country: facts.country }),
      },
      facts.country,
    );
  }

  private async decideForNetwork(networkId: string): Promise<ApiAccess> {
    const facts = (await this.networks.describe([networkId])).get(networkId);
    if (facts?.status !== 'approved' || facts.ownerUserId === null) return NO_PLAN;
    return this.ask(
      {
        userId: facts.ownerUserId,
        audience: 'organizer',
        roles: await this.rbac.rolesOf(facts.ownerUserId),
      },
      null,
    );
  }

  private async ask(context: EntitlementContext, country: string | null): Promise<ApiAccess> {
    const decision = await this.resolver.can(context, 'api.access', { consume: false });
    if (decision.allowed) return { allowed: true, country };
    return {
      allowed: false,
      reason: decision.reason,
      ...(decision.upgradePath === undefined ? {} : { upgradePath: decision.upgradePath }),
    };
  }
}
