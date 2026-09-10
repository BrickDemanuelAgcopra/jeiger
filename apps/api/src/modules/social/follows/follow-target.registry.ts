/**
 * "Does this thing exist, and may this person see it?" — for the three things
 * §19 row 2 lets an account follow.
 *
 * `modules/social` may not read `users`, `collections` or `businesses`, and a
 * follow table with no foreign key would otherwise accept any uuid at all: a
 * follower count on a business nobody can visit, a private collection followed
 * by somebody who was never invited to it.
 *
 * So it is the contributor pattern this codebase already uses five times
 * (`MediaOwnerRegistry`, `ContentSubjectRegistry`, `ModeEligibilityRegistry`,
 * `GeoEligibilityRegistry`, `DataRightsRegistry`): the module that owns the
 * entity registers in its own `onModuleInit` and answers about its own rows.
 *
 * **A target type nobody has claimed refuses every follow.** That is the same
 * posture an unclaimed media owner type takes, and for the same reason: the
 * failure of a module forgetting to register should be a 404 with a log line
 * naming it, not a table quietly filling with ids nothing can resolve.
 *
 * `user` is claimed by this module itself — a person is the one followable
 * thing `social` owns — and its visibility answer is "not blocked either way",
 * which is `SOC-1`'s whole rule in one line.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FollowTargetType } from '@jeiger/contracts';

/** What one module tells the registry about the thing it owns. */
export interface FollowTargetContributor {
  readonly targetType: FollowTargetType;
  /**
   * Does the target exist and may this account follow it?
   *
   * A contributor that cannot answer must **throw**; the registry turns that
   * into a refusal. Returning `true` on an error is how an outage in one module
   * becomes a write path in another.
   */
  canFollow(followerId: string, targetId: string): Promise<boolean>;
}

@Injectable()
export class FollowTargetRegistry {
  private readonly logger = new Logger(FollowTargetRegistry.name);
  private readonly contributors = new Map<FollowTargetType, FollowTargetContributor>();

  /**
   * Called by an owning module in its own `onModuleInit`.
   *
   * Registering twice throws rather than overwriting: two modules each
   * believing they own `business` would silently give one of them the last
   * word, and which one would depend on module initialisation order.
   */
  register(contributor: FollowTargetContributor): void {
    if (this.contributors.has(contributor.targetType)) {
      throw new Error(
        `Follow target "${contributor.targetType}" is already claimed. Two modules cannot own one entity.`,
      );
    }
    this.contributors.set(contributor.targetType, contributor);
    this.logger.log(`Registered follow target "${contributor.targetType}"`);
  }

  /** Which target types are claimed. Read by the tests and by the module README. */
  claimed(): FollowTargetType[] {
    return [...this.contributors.keys()].toSorted();
  }

  /** Fails closed: unclaimed, or a contributor that threw, is a refusal. */
  async canFollow(
    targetType: FollowTargetType,
    followerId: string,
    targetId: string,
  ): Promise<boolean> {
    const contributor = this.contributors.get(targetType);
    if (!contributor) {
      this.logger.warn(
        `No module has claimed follow target "${targetType}"; refusing. The module that owns the entity registers it in its own onModuleInit.`,
      );
      return false;
    }

    try {
      return await contributor.canFollow(followerId, targetId);
    } catch (error) {
      this.logger.error(
        `The "${targetType}" follow target could not answer canFollow: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }
}
