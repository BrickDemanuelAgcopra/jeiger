/**
 * What §25's "Upgrade package" turns on for one listing (P82 · `PAGE-1`).
 *
 * The public business page renders a logo, a custom call to action, a photo
 * slideshow, highlights and a Verified License badge — and every one of those
 * is a capability the *business* bought, asked on behalf of the *owner*, while
 * the person reading the page is a stranger who bought nothing. So this is the
 * service-side `can()` the P80 `raqAllowed` pattern established:
 * `{ userId: ownerUserId, audience: 'business', roles, categoryIds, country }`
 * with `consume: false`, and a throw anywhere is a denial.
 *
 * ## Why `audience: 'business'` is not the q543 bug
 *
 * `EntitlementMatrixService.resolve` takes the audience as a *parameter*, and
 * a plan's audience decides which default plan applies — so naming it here
 * resolves the business Free-page plan plus any business-audience subscription
 * the owner holds, whatever `users.user_type` says. That is why a claimed
 * listing renders its upgrades today even though nothing in `apps/api` ever
 * promotes an account (PRD §12 q543). The *dashboard write* routes go through
 * the guard, which derives the audience from the column, and those still deny
 * `plan` until an administrator promotes the owner.
 *
 * ## One batch, because a search page asks about twenty listings
 *
 * {@link upgradesForMany} resolves each listing concurrently rather than in a
 * loop with an await inside it; `can()` is cached per account per key, so the
 * twenty questions about one owner's twenty locations cost one matrix read.
 *
 * ## An unclaimed listing has no upgrades, and that is not a failure
 *
 * `ownerUserId` is null until somebody claims a listing. There is no account to
 * ask about, so every answer is `false` — which is exactly what a scraped,
 * unclaimed page should look like.
 */

import { Injectable, Logger } from '@nestjs/common';
import { pageUpgradesFor, type ConfigContext, type PageUpgrades } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import type { EntitlementContext } from '../../entitlement/can/entitlement-context.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import type { BusinessRow } from '../entities/business.entity.js';
import { BusinessService } from '../listing/business.service.js';

/** Nothing bought, nothing verified — an unclaimed listing, and the failure answer. */
const NONE: PageUpgrades = {
  branding: false,
  highlights: false,
  verifiedLicense: false,
  portfolio: false,
};

@Injectable()
export class PageUpgradesService {
  private readonly logger = new Logger(PageUpgradesService.name);

  constructor(
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
    private readonly businesses: BusinessService,
  ) {}

  /** The upgrades this listing's page carries. Never throws. */
  async upgradesFor(row: BusinessRow): Promise<PageUpgrades> {
    const licenseVerifiedAt = row.licenseVerifiedAt?.toISOString() ?? null;
    if (row.ownerUserId === null) {
      // A licence is a column, not a plan, so an unclaimed listing that somehow
      // holds one still shows the badge. It cannot, today — a verification is
      // submitted by an owner — but deriving the badge from the column rather
      // than from the claim keeps the two facts independent.
      return { ...NONE, verifiedLicense: licenseVerifiedAt !== null };
    }

    try {
      const context = await this.contextFor(row);
      const [branding, highlights, portfolio] = await Promise.all([
        this.allows(context, 'branding'),
        this.allows(context, 'highlights'),
        this.allows(context, 'portfolio'),
      ]);
      return pageUpgradesFor({
        brandingAllowed: branding,
        highlightsAllowed: highlights,
        portfolioAllowed: portfolio,
        licenseVerifiedAt,
      });
    } catch (error) {
      this.logger.error(
        `could not resolve page upgrades for ${row.id}; rendering none: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { ...NONE, verifiedLicense: licenseVerifiedAt !== null };
    }
  }

  /** The same question about several listings, in one pass. */
  async upgradesForMany(rows: readonly BusinessRow[]): Promise<ReadonlyMap<string, PageUpgrades>> {
    const answers = await Promise.all(
      rows.map(async (row): Promise<[string, PageUpgrades]> => [
        row.id,
        await this.upgradesFor(row),
      ]),
    );
    return new Map(answers);
  }

  /**
   * The pipeline's context for a listing's owner.
   *
   * `categoryIds` is step 3's input — `portfolio` is a `CATEGORY_ELIGIBILITY_KEYS`
   * entry (TAX-4), so a category closed to portfolios denies it here exactly as
   * it would on the write route, where `@WithBusinessCategoryContext()` puts the
   * same list on the request. `country` is step 2's.
   */
  private async contextFor(row: BusinessRow): Promise<EntitlementContext> {
    const ownerUserId = row.ownerUserId ?? '';
    const [roles, categoryIds, config] = await Promise.all([
      this.rbac.rolesOf(ownerUserId),
      this.businesses.categoryIdsOf(row.id),
      this.businesses.configContext(row.locationId),
    ]);

    return {
      userId: ownerUserId,
      audience: 'business',
      roles,
      categoryIds,
      // TASK-326 · the add-ons bought for this listing count on its own page.
      listingId: row.id,
      ...(config.region === undefined ? {} : { country: config.region }),
    };
  }

  /**
   * TASK-326 · `PAGE-2`, the Enhanced profile: whether this listing's own page
   * carries no other business's advertising. Asked on the owner's plans and
   * the listing's add-ons, like every upgrade. An unclaimed listing bought
   * nothing. **Throws** when it cannot be answered: the ad server treats a
   * throw as "serve nothing", so a page somebody paid to keep clear is not
   * sold to a competitor because a read failed.
   */
  async keepsCompetitorsOut(row: BusinessRow): Promise<boolean> {
    if (row.ownerUserId === null) return false;
    return this.allows(await this.contextFor(row), 'page.no_competitor_ads');
  }

  /** The config context of where a listing is: its country, or nothing. */
  regionOf(row: BusinessRow): Promise<ConfigContext> {
    return this.businesses.configContext(row.locationId);
  }

  /**
   * TASK-327 · whether this listing's plan or add-ons include a Verified
   * License (`licenses`). Asked only where `verification.license_requires_plan`
   * is on; an unclaimed listing has bought nothing.
   */
  async includesLicences(row: BusinessRow): Promise<boolean> {
    if (row.ownerUserId === null) return false;
    return this.allows(await this.contextFor(row), 'licenses');
  }

  private async allows(
    context: EntitlementContext,
    key: 'branding' | 'highlights' | 'portfolio' | 'page.no_competitor_ads' | 'licenses',
  ): Promise<boolean> {
    const decision = await this.resolver.can(context, key, { consume: false });
    return decision.allowed;
  }
}
