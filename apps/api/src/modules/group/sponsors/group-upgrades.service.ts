/**
 * What a group's page carries because somebody bought it (P82b · `PAGE-1`;
 * feature map §25 row 4).
 *
 * `PageUpgradesService` for a group, and deliberately its twin rather than a
 * generalisation of it: the two resolve **different audiences on different
 * holders** — a listing's upgrades are its owner's `business` plan, a group's
 * are its primary organizer's `organizer` plan — and a single service taking
 * "who and which audience" as parameters would be one place where the wrong
 * pair could be passed.
 *
 * ## An upgrade is a rendering decision, never a destructive one
 *
 * The columns are written under `@Requires('branding')` and **read only while
 * it still holds**. A plan that lapses hides the logo; the row keeps it, so
 * buying the plan again brings it back rather than asking an organizer to
 * upload it twice. That is ADR-090 §2, applied on the group side.
 *
 * ## It never throws
 *
 * A group whose entitlement could not be resolved renders no logo and no
 * website, and the page still renders. An upgrade nobody could confirm does
 * not show — the safe end of a question about what a public page carries.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { GroupUpgrades } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { EntitlementResolver } from '../../entitlement/can/entitlement-resolver.service.js';
import type { GroupRow } from '../entities/group.entity.js';
import type { GroupBrandingView } from './group-branding.service.js';

/** Nothing bought, or nothing resolvable. */
const NONE: GroupBrandingView = { logoMediaId: null, websiteUrl: null };

@Injectable()
export class GroupUpgradesService {
  private readonly logger = new Logger(GroupUpgradesService.name);

  constructor(
    private readonly resolver: EntitlementResolver,
    private readonly rbac: RbacService,
  ) {}

  /**
   * Both §25 answers for this group, in one pass. Never throws.
   *
   * A group with no primary organizer — one mid-transfer, or one whose
   * organizer's account was erased — holds nothing: there is no plan to ask
   * about, and rendering a logo on the strength of a column nobody is paying
   * for is the failure this whole service exists to prevent.
   */
  async upgradesFor(row: GroupRow): Promise<GroupUpgrades> {
    if (row.primaryOrganizerId === null) return { branding: false, sponsors: false };

    try {
      const organizerUserId = row.primaryOrganizerId;
      const [branding, sponsors] = await Promise.all([
        this.allows(organizerUserId, 'branding'),
        this.allows(organizerUserId, 'sponsors'),
      ]);
      return { branding, sponsors };
    } catch (error) {
      this.logger.error(
        `could not resolve upgrades for group ${row.id}; rendering none: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return { branding: false, sponsors: false };
    }
  }

  /**
   * Whether one organizer's own plan holds `key` — P100b's network page, whose
   * sponsors are its founder's to buy as a group's are its Primary
   * Organizer's (PRD §12 q917). Never throws: an answer nobody could confirm
   * is `false`, the rule above.
   */
  async organizerHolds(organizerUserId: string | null, key: 'sponsors'): Promise<boolean> {
    if (organizerUserId === null) return false;
    try {
      return await this.allows(organizerUserId, key);
    } catch (error) {
      this.logger.error(
        `could not resolve ${key} for organizer ${organizerUserId}; rendering none: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }

  /** The branding this group's page renders, given that answer. */
  brandingFor(row: GroupRow, upgrades: GroupUpgrades): GroupBrandingView {
    return upgrades.branding ? { logoMediaId: row.logoMediaId, websiteUrl: row.websiteUrl } : NONE;
  }

  /**
   * `can()` on the organizer's own plan, consuming nothing.
   *
   * `audience: 'organizer'` is named explicitly, the P82a rule: the audience is
   * a *parameter* of the matrix resolution, so a page resolves the organizer
   * plan whatever `users.user_type` happens to say (PRD §12 q543).
   */
  private async allows(organizerUserId: string, key: 'branding' | 'sponsors'): Promise<boolean> {
    const roles = await this.rbac.rolesOf(organizerUserId);
    const decision = await this.resolver.can(
      { userId: organizerUserId, audience: 'organizer', roles },
      key,
      { consume: false },
    );
    return decision.allowed;
  }
}
