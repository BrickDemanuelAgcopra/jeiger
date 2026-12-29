/**
 * What serving needs to know about enterprise contracts (P101c · `ADS-3`;
 * ADR-143 §3), resolved once per candidate-cache build — the same "cached
 * campaign state" P79's auction reads (PDD §13).
 *
 * A contract's lines serve only while **all** of these hold, and each is the
 * cheapest thing that can still say "no":
 *
 * 1. the contract is `active`, in force today in its own zone
 *    (`contractInForce`), and paid up (`billing_status = 'active'`);
 * 2. its organization is `active` — a suspension stops its brand everywhere;
 * 3. `can('enterprise.ads')` on the **founder's** plan (the q971 arrangement:
 *    nobody is signed in when a unit is served) — a lapsed plan stops serving
 *    within one cache lifetime, and stopping is never what a lapsed plan
 *    blocks.
 *
 * Out of those it answers three things: each line's terms (product, pricing,
 * price, cap), each brand's drawable covered locations, and which listings'
 * own pages an Enhanced Profile keeps other advertisers off. Never throws: an
 * organization that cannot be asked about serves nothing and suppresses
 * nothing, the P64 "fail toward showing less" rule — and for suppression that
 * means the page returns to the auction, which is the platform's default.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import {
  contractInForce,
  contractLineCovers,
  contractToday,
  type BrandLocation,
  type EnterpriseAdProduct,
  type EnterprisePricing,
} from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import { AttributionStore } from '../attribution/attribution.store.js';
import { AdSubjectsService } from '../campaigns/ad-subjects.service.js';
import { EnterpriseAdsStore } from './enterprise-ads.store.js';

/** One contract line, as a served unit is priced and capped by it. */
export interface EnterpriseLineTerms {
  readonly lineId: string;
  readonly contractId: string;
  readonly organizationId: string;
  readonly product: EnterpriseAdProduct;
  readonly pricing: EnterprisePricing;
  readonly priceMinor: number;
  readonly dailyCapMinor: number | null;
  readonly timezone: string;
  readonly locationIds: readonly string[];
}

export interface EnterpriseServingState {
  /** Lines that may serve now, by id. */
  readonly lines: ReadonlyMap<string, EnterpriseLineTerms>;
  /** A brand's drawable locations, already narrowed to each line's coverage, by line id. */
  readonly brandLocations: ReadonlyMap<string, readonly BrandLocation[]>;
  /** Listings an Enhanced Profile covers → the organization whose units alone may show there. */
  readonly enhanced: ReadonlyMap<string, string>;
  /** Organizations that may serve now; an organization campaign's listing must be one of their active locations. */
  readonly activeLocations: ReadonlyMap<string, ReadonlySet<string>>;
  /** P101d · campaign → location → the live tracking number a unit drawn there shows (ADR-144). */
  readonly trackingPhones: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

export const NO_ENTERPRISE: EnterpriseServingState = {
  lines: new Map(),
  brandLocations: new Map(),
  enhanced: new Map(),
  activeLocations: new Map(),
  trackingPhones: new Map(),
};

@Injectable()
export class EnterpriseServingService {
  private readonly logger = new Logger(EnterpriseServingService.name);

  constructor(
    private readonly store: EnterpriseAdsStore,
    private readonly subjects: AdSubjectsService,
    private readonly entitlements: EntitlementResolver,
    private readonly rbac: RbacService,
    // P101d · optional so a hand-built serving state shows no tracking number.
    @Optional() private readonly attribution?: AttributionStore,
  ) {}

  async state(now: Date): Promise<EnterpriseServingState> {
    try {
      return await this.build(now);
    } catch (error) {
      this.logger.error(
        `no enterprise serving: ${error instanceof Error ? error.message : String(error)}`,
      );
      return NO_ENTERPRISE;
    }
  }

  private async build(now: Date): Promise<EnterpriseServingState> {
    const contracts = await this.store.activeContracts();
    const lines = new Map<string, EnterpriseLineTerms>();
    const brandLocations = new Map<string, readonly BrandLocation[]>();
    const enhanced = new Map<string, string>();
    const activeLocations = new Map<string, ReadonlySet<string>>();

    for (const { contract, lines: contractLines } of contracts) {
      if (contract.billingStatus !== 'active') continue;
      if (!contractInForce(contract, contractToday(now, contract.timezone))) continue;
      // oxlint-disable-next-line no-await-in-loop -- one organization per contract, a handful at most.
      const locations = await this.servable(contract.organizationId);
      if (locations === null) continue;
      activeLocations.set(
        contract.organizationId,
        new Set(locations.map((location) => location.businessId)),
      );

      for (const line of contractLines) {
        const terms: EnterpriseLineTerms = {
          lineId: line.id,
          contractId: contract.id,
          organizationId: contract.organizationId,
          product: line.product,
          pricing: line.pricing,
          priceMinor: Number(line.priceMinor),
          dailyCapMinor: line.dailyCapMinor === null ? null : Number(line.dailyCapMinor),
          timezone: contract.timezone,
          locationIds: [...line.locationIds],
        };
        lines.set(line.id, terms);
        const covered = locations.filter((location) =>
          contractLineCovers(line, location.businessId),
        );
        brandLocations.set(line.id, covered);
        if (line.product === 'enhanced_profile') {
          for (const location of covered)
            enhanced.set(location.businessId, contract.organizationId);
        }
      }
    }
    return {
      lines,
      brandLocations,
      enhanced,
      activeLocations,
      trackingPhones: await this.trackingPhones(),
    };
  }

  /**
   * Live tracking numbers by campaign and location. A failed read shows the
   * location's own number instead — a unit without a tracking number is the
   * ad that was bought, minus a count.
   */
  /**
   * TASK-335 · campaign → (location → daily budget). Read once per cache
   * build. A failed read is logged and answers no budgets: the contract
   * line's own cap still holds, so the worst case is the limit that existed
   * before this one.
   */
  async locationBudgets(
    campaignIds: readonly string[],
  ): Promise<ReadonlyMap<string, ReadonlyMap<string, number>>> {
    try {
      return await this.store.locationBudgetsOf(campaignIds);
    } catch (error) {
      this.logger.warn(
        `no location budgets this build: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Map();
    }
  }

  private async trackingPhones(): Promise<ReadonlyMap<string, ReadonlyMap<string, string>>> {
    if (this.attribution === undefined) return new Map();
    try {
      const phones = new Map<string, Map<string, string>>();
      for (const number of await this.attribution.liveNumbers()) {
        const byLocation = phones.get(number.campaignId) ?? new Map<string, string>();
        byLocation.set(number.businessId, number.number);
        phones.set(number.campaignId, byLocation);
      }
      return phones;
    } catch (error) {
      this.logger.warn(
        `no tracking numbers this build: ${error instanceof Error ? error.message : String(error)}`,
      );
      return new Map();
    }
  }

  /**
   * The organization's drawable locations when it may serve at all, else
   * `null`: active, and its founder's plan sells `enterprise.ads`.
   */
  private async servable(organizationId: string): Promise<BrandLocation[] | null> {
    const organization = await this.subjects.organizationOf(organizationId);
    if (organization?.status !== 'active' || organization.ownerUserId === null) return null;
    if (!(await this.entitled(organization.ownerUserId))) return null;
    return this.subjects.brandLocations(organizationId);
  }

  /** `can('enterprise.ads')` on the founder's plan. A throw is a "no". */
  private async entitled(ownerUserId: string): Promise<boolean> {
    try {
      const roles = await this.rbac.rolesOf(ownerUserId);
      const decision = await this.entitlements.can(
        { userId: ownerUserId, audience: 'business', roles, categoryIds: [] },
        'enterprise.ads',
        { consume: false },
      );
      return decision.allowed;
    } catch (error) {
      this.logger.warn(
        `could not ask can('enterprise.ads') of ${ownerUserId}; not serving: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }
}
