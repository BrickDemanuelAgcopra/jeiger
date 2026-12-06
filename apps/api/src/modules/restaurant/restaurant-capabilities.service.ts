/**
 * Whether a business may take a reservation, a waitlist party or a kiosk
 * request right now (P81 · `RST-1`, `TAX-4`; ADR-089 §2) — the P80
 * `ServiceTargetsService` shape applied to the Restaurant Suite.
 *
 * `reservations` and `kiosk` are **business** capabilities: feature map §29
 * sells them to businesses, `TAX-4` confines `reservations` to categories, and
 * the `restaurant` flag gates both. A guest holds none of them, so the guest's
 * routes carry no `@Requires()` and the capability is asked here, **of the
 * business, at the act**: `can(key)` on the owner's `business` plan with the
 * listing's categories and country. It is asked again at every act that uses
 * it — hold, confirm, modify, join — so a rule written or a plan lapsed since
 * the business switched reservations on stops the next booking (the P61 rule).
 * A throw is a denial.
 *
 * Every lookup here runs **before** any row lock (the P60 rule).
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import type { FeatureKey, FlagContext, PermissionKey } from '@jeiger/contracts';

import {
  SERVICE_PROVIDERS,
  type ServiceProviderFacts,
  type ServiceProvidersPort,
} from '../business/service-providers/service-providers.port.js';
import { RbacService } from '../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../entitlement/can/entitlement-resolver.service.js';
import { FlagsService } from '../flags/flags.service.js';
import { RestaurantRejectedError } from './restaurant.errors.js';

/** The key a reservation, a waitlist and a kiosk are worked under at a business. */
export const RESERVATION_PERMISSION = 'permission.reservation.manage' satisfies PermissionKey;

export type RestaurantCapability = Extract<
  FeatureKey,
  'reservations' | 'kiosk' | 'guest_manager' | 'menu_vision'
>;

/** Who a model call made on a restaurant's behalf is made as: its owner (P98a). */
export interface OwnerCallContext {
  readonly userId: string;
  readonly audience: 'business';
  readonly roles: readonly string[];
  readonly categoryIds: readonly string[];
  readonly country?: string;
}

@Injectable()
export class RestaurantCapabilities {
  private readonly logger = new Logger(RestaurantCapabilities.name);

  constructor(
    @Inject(SERVICE_PROVIDERS) private readonly providers: ServiceProvidersPort,
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
    private readonly flags: FlagsService,
  ) {}

  /** Is the Restaurant Suite on for this caller? The guest's side asks the flag directly. */
  async flagOn(context: FlagContext): Promise<boolean> {
    try {
      return await this.flags.isOn('restaurant', context);
    } catch {
      return false;
    }
  }

  /**
   * Is the guest experience survey on for this venue's market? (P85d · `REV-3`.)
   *
   * Its own flag rather than `restaurant`'s, because an operator stopping
   * surveys must not have to stop reservations to do it — and **no feature
   * key**: §29's matrix sells no tier of a survey, so `gates` is empty and the
   * question is asked here, which is the arrangement P82b wrote down for a flag
   * nobody asks at `can()`.
   *
   * Fails **closed**, as `flagOn` does: an unreadable flag stops a message
   * going out rather than sending one nobody decided to send.
   */
  async surveyFlagOn(context: FlagContext): Promise<boolean> {
    try {
      return await this.flags.isOn('guest_survey', context);
    } catch {
      return false;
    }
  }

  async facts(businessId: string): Promise<ServiceProviderFacts | undefined> {
    return (await this.providers.describe([businessId])).get(businessId);
  }

  async describe(ids: readonly string[]): Promise<ReadonlyMap<string, ServiceProviderFacts>> {
    return ids.length === 0 ? new Map() : this.providers.describe(ids);
  }

  /**
   * A published, claimed listing whose owner's plan allows the key. With
   * `setup`, a listing still waiting for review counts too (TASK-268): its
   * owner may prepare an add-on — a floor, a menu — before it is live, while
   * nothing that reaches a guest runs until it is.
   */
  async allows(
    facts: ServiceProviderFacts | undefined,
    key: RestaurantCapability,
    options: { readonly setup?: boolean } = {},
  ): Promise<boolean> {
    if (facts === undefined || facts.ownerUserId === null) return false;
    if (!facts.published && !(options.setup === true && facts.pendingReview === true)) {
      return false;
    }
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
        key,
        { consume: false },
      );
      return decision.allowed;
    } catch (error) {
      this.logger.error(
        `could not ask can('${key}') for ${facts.businessId}; treated as not allowed: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /**
   * Setting up the Guest Manager's floor is the add-on (P97a · `RST-2`): asked
   * of the **owner's** plan at every setup act, whoever the host is — the
   * route's `@Requires('guest_manager')` reads the caller's own plan, and a
   * host holds none (ADR-130 §2). Before any lock.
   */
  async assertGuestManager(
    businessId: string,
    options: { readonly setup?: boolean } = {},
  ): Promise<void> {
    const facts = await this.facts(businessId);
    if (facts === undefined) throw new RestaurantRejectedError('not_found', 'Not found.');
    assertLiveFor(facts, options.setup === true);
    if (!(await this.allows(facts, 'guest_manager', options))) {
      throw new RestaurantRejectedError(
        'not_eligible',
        'This restaurant’s plan does not include the Guest Manager.',
        { featureKey: 'guest_manager' },
      );
    }
  }

  /**
   * Menu Vision is sold to the business (P98a · `RST-3`; feature map §29), so
   * it is asked of the **owner's** plan at every import — the q868 rule the
   * Guest Manager set, because a manager holding `permission.menu.manage`
   * holds no plan of their own. Before any model is reached.
   */
  async assertMenuVision(businessId: string): Promise<ServiceProviderFacts> {
    const facts = await this.facts(businessId);
    if (facts === undefined) throw new RestaurantRejectedError('not_found', 'Not found.');
    // Reading a photographed menu is setup: a listing waiting for review may (TASK-268).
    assertLiveFor(facts, true);
    if (!(await this.allows(facts, 'menu_vision', { setup: true }))) {
      throw new RestaurantRejectedError(
        'not_eligible',
        'This restaurant’s plan does not include Menu Vision.',
        { featureKey: 'menu_vision' },
      );
    }
    return facts;
  }

  /**
   * The owner's `can()` context, for a model call whose prompt row names a
   * feature key: `AiService` asks the row's key again with it, and the owner is
   * who the capability was sold to. `null` for an unclaimed listing.
   */
  async ownerContext(facts: ServiceProviderFacts): Promise<OwnerCallContext | null> {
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
   * Does this account run this business's book? A guest who does is refused a
   * booking of their own venue (it would count toward its own figures). The
   * caller chooses the failure direction.
   */
  async worksBook(userId: string, businessId: string, whenUnknown: boolean): Promise<boolean> {
    try {
      return await this.rbac.can(userId, RESERVATION_PERMISSION, businessId);
    } catch {
      return whenUnknown;
    }
  }
}

/**
 * TASK-268: a listing waiting for review is refused for what it is — not live
 * yet — rather than for a plan it may well hold. Setup acts pass it; acts that
 * reach a guest (texts, to-go, seating) wait for approval. Any other status
 * that is not live falls through to the plan check, which refuses it as before.
 */
function assertLiveFor(facts: ServiceProviderFacts, setup: boolean): void {
  if (facts.published || setup || facts.pendingReview !== true) return;
  throw new RestaurantRejectedError(
    'not_live',
    'This listing is waiting for review. Guests can be served here once JEIGER approves it; ' +
      'you can set up the floor and the menu now.',
  );
}
