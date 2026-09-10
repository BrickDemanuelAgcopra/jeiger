/**
 * What `entitlement` contributes to the support console (feature map §38,
 * `PLAN-1`, `PLAN-2`).
 *
 * Two of §38's nine panels: "**subscription** … status" and "**entitlement**
 * status". They are two rather than one because they answer different
 * questions and a support agent asks them in that order:
 *
 *  - *What has this person bought?* — the `user_subscriptions` rows, with their
 *    store and renewal dates. This is the panel that answers "I paid and it did
 *    not work".
 *  - *What can they actually do?* — the resolved matrix. This is the panel that
 *    answers "why can I not create an event", and it is not derivable from the
 *    first: the matrix is the union of active plans and add-ons, cached, and the
 *    interesting failure is exactly when the two disagree.
 *
 * Both are `permission.user.read`, which is the console's floor: neither panel
 * lets anybody change anything, and an agent who can look an account up needs
 * to be able to see what it is entitled to before they can help.
 *
 * ## The matrix is read at the caller's *own* audience, not guessed
 *
 * `EntitlementMatrixService.resolve` takes an audience, and an account can be a
 * consumer and a business at once. The panel resolves all three rather than
 * picking one, because a support agent looking at a business owner needs the
 * business answer and the consumer answer, and choosing for them would hide the
 * half they were asking about.
 *
 * ## It reads through the cache, deliberately
 *
 * A panel that bypassed `entitlement_cache` would answer a question nobody
 * asked: the caller's problem is what the *platform* thinks they can do, which
 * is what the cache says. If the cache is wrong, that is the bug — and it is
 * visible only if the console shows the same value the pipeline uses.
 *
 * ## The registry is injected `@Optional()`
 *
 * `TrustModule` is in `api-core` and `api-worker` and **not** in `indexer`,
 * which holds no console and serves no HTTP. A required dependency would make
 * that process fail to boot for want of a panel it could never render. The
 * absence is not silent: `SupportConsoleRegistry` answers `unclaimed` for a
 * section nothing has claimed, which is exactly the signal a console needs, and
 * this class logs once at start-up when it finds no registry.
 *
 * This is deliberately *weaker* than `DataRightsRegistry`'s posture, and the
 * difference is what is at stake: a missing erasure contributor leaves personal
 * data behind, and a missing support panel is a panel that says so.
 */

import { Injectable, Logger, Optional, type OnModuleInit } from '@nestjs/common';
import { FEATURE_AUDIENCES } from '@jeiger/contracts';

import { SupportConsoleRegistry } from '../../trust/support/support-console.registry.js';
import { EntitlementMatrixService } from '../matrix/entitlement-matrix.service.js';
import { PlanService } from '../plans/plan.service.js';

@Injectable()
export class EntitlementSupportContributor implements OnModuleInit {
  private readonly logger = new Logger(EntitlementSupportContributor.name);

  constructor(
    @Optional() private readonly registry: SupportConsoleRegistry | undefined,
    private readonly plans: PlanService,
    private readonly matrix: EntitlementMatrixService,
  ) {}

  onModuleInit(): void {
    if (this.registry === undefined) {
      this.logger.log('No support console in this process; contributing no panels.');
      return;
    }

    this.registry.register({
      section: 'subscription',
      permission: 'permission.user.read',
      load: async (userId) => this.subscriptions(userId),
    });

    this.registry.register({
      section: 'entitlement',
      permission: 'permission.user.read',
      load: async (userId) => this.entitlements(userId),
    });
  }

  private async subscriptions(userId: string): Promise<unknown> {
    const rows = await this.plans.subscriptionsFor(userId);
    return rows.map((row) => ({
      id: row.id,
      planId: row.planId,
      status: row.status,
      store: row.store,
      renewsAt: row.renewsAt?.toISOString() ?? null,
      endsAt: row.endsAt?.toISOString() ?? null,
      // The provider's own id, so an agent can find the charge in Stripe or in
      // App Store Connect. It is not a secret and it is the one field that
      // makes a billing conversation resolvable.
      externalId: row.externalId,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  private async entitlements(userId: string): Promise<unknown> {
    const resolved = await Promise.all(
      FEATURE_AUDIENCES.map(async (audience) => [
        audience,
        await this.matrix.resolve(userId, audience),
      ]),
    );
    return Object.fromEntries(resolved);
  }
}
