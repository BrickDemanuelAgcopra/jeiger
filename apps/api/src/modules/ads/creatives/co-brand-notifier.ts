/**
 * Tells a co-brand partner it is asked (q1012 · `ADS-3`; PRD §12 q998;
 * feature map §26 row 4 "co-branded").
 *
 * When an organization submits a co-branded variant it waits for the partner
 * listing, and nothing else would tell the listing so: every account holding
 * `permission.marketing.manage` there — the same people who may approve it —
 * is sent `business.co_brand_requested`, naming the asking brand and the
 * creative's headline. Recipients are every grant at the listing **and at
 * every scope that reaches it** (its organization and location groups — the
 * grants `RbacService.can` walks, TASK-101o, q998), then `can()` on each, so a
 * brand's own marketing members, who may answer in any of its locations'
 * queues, are told too, and a role's permissions stay the catalogue's.
 *
 * Best-effort, like every announcer here: a notice that cannot be sent is
 * logged and never fails the submit that caused it.
 */

import { Injectable, Logger } from '@nestjs/common';

import { RbacScopeParentRegistry } from '../../config/rbac/rbac-scope-parent.registry.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { AdSubjectsService } from '../campaigns/ad-subjects.service.js';
import type { CreativeVariantRow } from './creative-variant.store.js';

const MARKETING = 'permission.marketing.manage';

@Injectable()
export class CoBrandNotifier {
  private readonly logger = new Logger(CoBrandNotifier.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly rbac: RbacService,
    private readonly subjects: AdSubjectsService,
    private readonly parents: RbacScopeParentRegistry,
  ) {}

  /** A co-branded variant now waits for its partner. */
  async requested(variant: CreativeVariantRow): Promise<void> {
    const businessId = variant.partnerBusinessId;
    if (businessId === null) return;
    try {
      const [team, businessName, organization] = await Promise.all([
        this.marketingTeamOf(businessId),
        this.subjects.partnerName(businessId),
        this.subjects.organizationOf(variant.organizationId),
      ]);
      if (team.length === 0) return;
      await this.notifications.trigger({
        templateKey: 'business.co_brand_requested',
        recipients: team.map((userId) => ({ userId })),
        variables: {
          organizationName: organization?.name ?? 'An organization',
          businessName: businessName ?? 'your listing',
          headline: variant.headline,
        },
        // One notice per submission: a recalled and resubmitted variant is asked again.
        idempotencyKey: `co-brand-requested:${variant.id}:${variant.updatedAt.getTime()}`,
      });
    } catch (error) {
      this.logger.error(
        `could not tell the partner of creative ${variant.id}: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }

  private async marketingTeamOf(businessId: string): Promise<string[]> {
    const scopes = [businessId, ...(await this.parents.parentsOf(businessId))];
    const assignments = (
      await Promise.all(scopes.map(async (scope) => this.rbac.assignmentsAt(scope)))
    ).flat();
    const candidates = [...new Set(assignments.map((assignment) => assignment.userId))];
    const allowed = await Promise.all(
      candidates.map(async (userId) => this.rbac.can(userId, MARKETING, businessId)),
    );
    return candidates.filter((_, index) => allowed[index]);
  }
}
