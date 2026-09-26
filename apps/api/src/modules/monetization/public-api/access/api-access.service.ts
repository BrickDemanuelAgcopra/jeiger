/**
 * May this business hold public-API credentials at all? (P91 · ADR-118 §3.)
 *
 * `api.access` is a **business** capability in feature map §29's matrix, so it
 * is asked of the listing **owner's** `business` plan, with the listing's
 * categories and country — `RestaurantCapabilities`' shape (P81). It is asked
 * with `consume: false`: `@Requires` would spend one unit of the `quota` cell
 * per request, which would make the cell a count of applications created, and
 * what that cell's number means is PRD §12 q746. Calls are metered against the
 * API **tier** and billed as overage (`MON-3`), never refused by a second counter.
 *
 * Asked at every credential write **and** on every call — a plan can lapse while
 * a key sits in somebody's server — with the answer reused for
 * `ACCESS_CACHE_SECONDS` (PDD §20: an entitlement change is seen within a
 * minute). An unclaimed or unpublished listing has no owner whose plan could
 * sell anything, so it is `plan`. Every failure is a denial.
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
import { ACCESS_CACHE_SECONDS, redisKeys } from '../public-api.constants.js';
import type { PublicApiRedis } from '../public-api.types.js';

export type ApiAccess =
  | { readonly allowed: true; readonly country: string | null }
  | { readonly allowed: false; readonly reason: DenyReason; readonly upgradePath?: string };

@Injectable()
export class ApiAccessService {
  private readonly logger = new Logger(ApiAccessService.name);

  constructor(
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
    @InjectRedis('cache') private readonly redis: PublicApiRedis,
  ) {}

  /** The decision, fresh — for the credential writes. */
  async decide(businessId: string): Promise<ApiAccess> {
    try {
      const facts = (await this.providers.describe([businessId])).get(businessId);
      if (facts === undefined || !facts.published || facts.ownerUserId === null) {
        return { allowed: false, reason: 'plan' };
      }
      const roles = await this.rbac.rolesOf(facts.ownerUserId);
      const decision = await this.resolver.can(
        {
          userId: facts.ownerUserId,
          audience: 'business',
          roles,
          categoryIds: facts.categoryIds,
          ...(facts.country === null ? {} : { country: facts.country }),
        },
        'api.access',
        { consume: false },
      );
      if (decision.allowed) return { allowed: true, country: facts.country };
      return {
        allowed: false,
        reason: decision.reason,
        ...(decision.upgradePath === undefined ? {} : { upgradePath: decision.upgradePath }),
      };
    } catch (error) {
      this.logger.error(
        `could not ask can('api.access') for ${businessId}; treated as not allowed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { allowed: false, reason: 'plan' };
    }
  }

  /** The decision, reused for up to a minute — for the gateway, which asks on every call. */
  async cached(businessId: string): Promise<ApiAccess> {
    const key = redisKeys.access(businessId);
    try {
      const hit = await this.redis.get(key);
      if (hit !== null) return JSON.parse(hit) as ApiAccess;
    } catch {
      // A cache that cannot be read is a cache miss, not a refusal.
    }
    const decision = await this.decide(businessId);
    try {
      await this.redis.set(key, JSON.stringify(decision), 'EX', ACCESS_CACHE_SECONDS);
    } catch {
      // Not caching is only slower.
    }
    return decision;
  }

  /** A credential write changes nothing about access, but a portal read after a plan change should not wait a minute. */
  async forget(businessId: string): Promise<void> {
    try {
      await this.redis.del(redisKeys.access(businessId));
    } catch {
      // Expires by itself.
    }
  }
}
