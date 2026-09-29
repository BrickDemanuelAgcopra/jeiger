/**
 * Whether a business may have the AI receptionist right now, asked of its
 * **owner** (P99a · `AIP-1`; ADR-133 §3).
 *
 * `receptionist` is sold to the business (PLAN-1's "AI Receptionist/Host"
 * add-on) and exercised by whoever runs its front of house — a host holding
 * `permission.reservation.manage` holds no plan of their own — so the key is
 * asked of the owner's plan in the service (q868's rule), with the listing's
 * categories (`TAX-4` names `receptionist` among the category-eligible
 * capabilities) and country. `can()` step 1 is the `ai_receptionist` flag.
 *
 * It is asked at **every act that uses it**: every settings write, every
 * number bought, and every call that rings — so a lapsed add-on or a flag
 * switched off stops the next call rather than the next deploy (the P61
 * rule). A throw is a denial.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import {
  SERVICE_PROVIDERS,
  type ServiceProviderFacts,
  type ServiceProvidersPort,
} from '../../business/service-providers/service-providers.port.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import type { AiCallContext } from '../ai.port.js';
import { ReceptionistRejectedError } from './receptionist.errors.js';

@Injectable()
export class ReceptionistAccess {
  private readonly logger = new Logger(ReceptionistAccess.name);

  constructor(
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
  ) {}

  async facts(businessId: string): Promise<ServiceProviderFacts | undefined> {
    return (await this.providers.describe([businessId])).get(businessId);
  }

  /** A published, claimed listing whose owner's plan allows `receptionist`. */
  async allows(facts: ServiceProviderFacts | undefined): Promise<boolean> {
    if (facts === undefined || !facts.published || facts.ownerUserId === null) return false;
    try {
      const context = await this.ownerContext(facts);
      if (context === null) return false;
      const decision = await this.resolver.can(context, 'receptionist', { consume: false });
      return decision.allowed;
    } catch (error) {
      this.logger.error(
        `could not ask can('receptionist') for ${facts.businessId}; treated as not allowed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /** The facts of a business whose owner has the add-on, or a refusal. Before any write. */
  async assertAllowed(businessId: string): Promise<ServiceProviderFacts> {
    const facts = await this.facts(businessId);
    if (facts === undefined) throw new ReceptionistRejectedError('not_found', 'Not found.');
    if (!(await this.allows(facts))) {
      throw new ReceptionistRejectedError(
        'not_eligible',
        'This business’s plan does not include the AI receptionist.',
        { featureKey: 'receptionist' },
      );
    }
    return facts;
  }

  /**
   * Who a model call made on the business's behalf is made as: its owner, the
   * account the add-on was sold to. `null` for an unclaimed listing.
   */
  async ownerContext(
    facts: ServiceProviderFacts,
  ): Promise<(AiCallContext & { readonly userId: string; readonly audience: 'business' }) | null> {
    if (facts.ownerUserId === null) return null;
    const roles = await this.rbac.rolesOf(facts.ownerUserId);
    return {
      userId: facts.ownerUserId,
      audience: 'business',
      roles,
      categoryIds: facts.categoryIds,
      ...(facts.country === null ? {} : { country: facts.country }),
    };
  }
}
