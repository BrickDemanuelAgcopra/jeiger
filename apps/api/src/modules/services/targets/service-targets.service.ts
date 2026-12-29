/**
 * Who may receive a Request-a-Quote lead (P80 · `SVC-1`, `TAX-4`; ADR-088 §2).
 *
 * A lead is delivered to a business, and the capability it exercises is the
 * business's `raq` — feature map §29 sells it to businesses, `TAX-4` lets an
 * administrator confine it to categories, and the `services` flag gates it. So
 * one question decides it: **`can('raq')` asked on the business owner's plan**,
 * with the listing's categories as step 3's input and its country as step 2's.
 * The flag, the category rule and the plan answer together, in the pipeline's
 * own order, and nothing here branches on a plan or a category.
 *
 * It is asked **when the consumer sends**, not only when the business switched
 * leads on: a category rule written, or a plan that lapsed, since the business
 * last saved its settings must stop the next lead (the P61 rule — ask again at
 * the act that uses it). The audience is `business`, fixed, as dating asks
 * `consumer` for its own capabilities: the plan that sells `raq` is a business
 * plan whoever owns the listing (PRD §12 q521).
 *
 * The business's own switch (`accepting_leads`) comes first, because a
 * business that turned leads off should read "not accepting" rather than "not
 * eligible". A consumer who works the business's inbox is refused
 * (`own_business`): sending oneself a lead would count toward one's own
 * response rate.
 *
 * Every lookup here runs **before** any row lock is taken — the P60 rule: a
 * connection-hungry question asked while holding `FOR UPDATE` is how a pool
 * starves.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ServiceTargetVerdict } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import {
  SERVICE_PROVIDERS,
  type ServiceProviderFacts,
  type ServiceProvidersPort,
} from '../../business/service-providers/service-providers.port.js';
import type { ServiceSettingsRow } from '../entities/services.entities.js';
import { LEAD_PERMISSION } from '../services.constants.js';
import { ServicesStore } from '../services.store.js';

export interface TargetAnswer {
  readonly verdict: ServiceTargetVerdict;
  readonly facts: ServiceProviderFacts | undefined;
  readonly settings: ServiceSettingsRow | undefined;
}

@Injectable()
export class ServiceTargetsService {
  private readonly logger = new Logger(ServiceTargetsService.name);

  constructor(
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
    private readonly store: ServicesStore,
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
  ) {}

  async facts(businessId: string): Promise<ServiceProviderFacts | undefined> {
    return (await this.providers.describe([businessId])).get(businessId);
  }

  async describe(
    businessIds: readonly string[],
  ): Promise<ReadonlyMap<string, ServiceProviderFacts>> {
    return this.providers.describe(businessIds);
  }

  /** TASK-321 · published, claimed listings near a point, filed under these categories. */
  async near(input: Parameters<ServiceProvidersPort['near']>[0]) {
    return this.providers.near(input);
  }

  /** A verdict for each business, in one batch per store. */
  async verdicts(
    businessIds: readonly string[],
    consumerId: string,
  ): Promise<Map<string, TargetAnswer>> {
    const ids = [...new Set(businessIds)];
    const [facts, settings] = await Promise.all([
      this.providers.describe(ids),
      this.store.settingsFor(ids),
    ]);

    const answers = await Promise.all(
      ids.map(async (businessId): Promise<[string, TargetAnswer]> => {
        const fact = facts.get(businessId);
        const setting = settings.get(businessId);
        return [
          businessId,
          {
            verdict: await this.verdictFor(fact, setting, consumerId),
            facts: fact,
            settings: setting,
          },
        ];
      }),
    );
    return new Map(answers);
  }

  private async verdictFor(
    facts: ServiceProviderFacts | undefined,
    settings: ServiceSettingsRow | undefined,
    consumerId: string | null,
  ): Promise<ServiceTargetVerdict> {
    if (facts === undefined || !facts.published || facts.ownerUserId === null) return 'not_found';
    if (consumerId !== null && (await this.worksInbox(consumerId, facts.businessId, true))) {
      return 'own_business';
    }
    if (settings?.acceptingLeads !== true) return 'not_accepting';
    return (await this.raqAllowed(facts)) ? 'eligible' : 'not_eligible';
  }

  /** The Nearby Jobs claim's and the appointment request's question: may this business take work? */
  async mayTakeWork(facts: ServiceProviderFacts | undefined): Promise<boolean> {
    if (facts === undefined || !facts.published || facts.ownerUserId === null) return false;
    return this.raqAllowed(facts);
  }

  /**
   * `can('raq')` on the owner's plan. A throw anywhere is a denial — the
   * pipeline's own posture, and the only safe one for a question whose "yes"
   * sends somebody's project to a business.
   */
  async raqAllowed(facts: ServiceProviderFacts): Promise<boolean> {
    if (facts.ownerUserId === null) return false;
    try {
      const roles = await this.rbac.rolesOf(facts.ownerUserId);
      const decision = await this.resolver.can(
        {
          userId: facts.ownerUserId,
          audience: 'business',
          roles,
          categoryIds: facts.categoryIds,
          ...(facts.country === null ? {} : { country: facts.country }),
        },
        'raq',
        { consume: false },
      );
      return decision.allowed;
    } catch (error) {
      this.logger.error(
        `could not ask can('raq') for ${facts.businessId}; treated as not eligible: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /**
   * Does this account work this business's inbox?
   *
   * `whenUnknown` is the caller's failure direction, because the question is
   * asked both ways round: refusing a self-sent lead fails toward "yes" (a
   * consumer who cannot be shown not to work the inbox is not sent a lead),
   * granting sight of a project's photos fails toward "no".
   */
  async worksInbox(userId: string, businessId: string, whenUnknown: boolean): Promise<boolean> {
    try {
      return await this.rbac.can(userId, LEAD_PERMISSION, businessId);
    } catch {
      return whenUnknown;
    }
  }
}
