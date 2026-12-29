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
  UNMETERED_RECEPTIONIST_MINUTES,
  receptionistMinutesOf,
  type ReceptionistMinutes,
} from '@jeiger/contracts';

import {
  SERVICE_PROVIDERS,
  type ServiceProviderFacts,
  type ServiceProvidersPort,
} from '../../business/service-providers/service-providers.port.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import type { AiCallContext } from '../ai.port.js';
import { ReceptionistRejectedError } from './receptionist.errors.js';

const MINUTES_KEY = 'receptionist.minutes';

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

  /**
   * TASK-334 · the owner's `receptionist.minutes` for this period.
   *
   * Three answers, and only one stops a call: a plan with **no cell** does not
   * meter (the receptionist was sold before the quota existed, and a missing
   * cell must not silence it); a cell with minutes left is a count; a cell at
   * its limit is `over`. A quota that **could not be read** is not `over` — a
   * counter outage must not stop a business's phone being answered.
   */
  async minutes(facts: ServiceProviderFacts | undefined): Promise<ReceptionistMinutes> {
    if (facts === undefined) return UNMETERED_RECEPTIONIST_MINUTES;
    try {
      const context = await this.ownerContext(facts);
      if (context === null) return UNMETERED_RECEPTIONIST_MINUTES;
      const decision = await this.resolver.can(context, MINUTES_KEY, { consume: false });
      if (decision.allowed) {
        const cell = decision.entitlement;
        if (cell === undefined || cell.limit === null) return UNMETERED_RECEPTIONIST_MINUTES;
        return {
          metered: true,
          limit: cell.limit,
          remaining: cell.remaining,
          resetsAt: cell.resetsAt,
          over: false,
        };
      }
      // The resolver also says `quota`, with no reset, when the counter cannot be read.
      if (decision.reason === 'quota' && decision.resetsAt !== undefined) {
        return {
          metered: true,
          limit: null,
          remaining: 0,
          resetsAt: decision.resetsAt,
          over: true,
        };
      }
      return UNMETERED_RECEPTIONIST_MINUTES;
    } catch (error) {
      this.logger.error(
        `could not read ${MINUTES_KEY} for ${facts.businessId}; treated as not metered: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return UNMETERED_RECEPTIONIST_MINUTES;
    }
  }

  /**
   * Count a finished call's minutes against the period. One unit per started
   * minute, stopping at the first that is not counted (no cell, or the limit
   * reached mid-call — the call was already answered, so the rest is not owed).
   * Answers how many were counted; never throws.
   */
  async spendMinutes(
    facts: ServiceProviderFacts | undefined,
    durationSeconds: number | null,
  ): Promise<number> {
    const minutes = receptionistMinutesOf(durationSeconds);
    if (facts === undefined || minutes === 0) return 0;
    try {
      const context = await this.ownerContext(facts);
      if (context === null) return 0;
      let counted = 0;
      while (counted < minutes) {
        // Sequential on purpose: whether the next minute is counted depends on this one's answer.
        // eslint-disable-next-line no-await-in-loop
        const decision = await this.resolver.can(context, MINUTES_KEY, { consume: true });
        if (!decision.allowed || decision.entitlement?.limit == null) break;
        counted += 1;
      }
      return counted;
    } catch (error) {
      this.logger.error(
        `could not count a call's minutes for ${facts.businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return 0;
    }
  }
}
