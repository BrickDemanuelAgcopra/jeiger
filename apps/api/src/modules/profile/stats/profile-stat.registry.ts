/**
 * Member-since, RSVP count, review count — and every one of them belongs to a
 * different module (feature map §2).
 *
 * `users.created_at` is `identity`'s, `rsvps` is P48's and `reviews` is P22's,
 * and CLAUDE.md forbids this module reading any of them. A `ProfileService`
 * that knew how to count an RSVP would be the one place every future statistic
 * has to be added, and it would have to import three modules to draw one line
 * of a profile.
 *
 * So this is the contributor pattern the codebase already uses four times
 * (`ModeEligibilityRegistry`, `GeoEligibilityRegistry`, `DataRightsRegistry`,
 * `MediaOwnerRegistry`): the module that owns the number registers a
 * contributor in its own `onModuleInit` and answers for one key.
 *
 * Three rules, and they are the same three those registries have:
 *
 * **A statistic nobody contributed is absent, not zero.** "This account has
 * written 0 reviews" and "reviews do not exist in this deployment yet" are
 * different statements, and only one of them is true today.
 *
 * **A contributor that throws is absent too.** A profile that failed to render
 * because the review service was slow would make one module's outage look like
 * every profile being broken. The statistic drops out; the profile is served.
 *
 * **Which statistics are *shown* is not decided here.** `profile.visible_stats`
 * is, and it is also the display order — so a deployment can hold a number
 * without publishing it, which is what "Visibility of activity stats" in
 * feature map §2's Super Admin column asks for.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { ProfileStat } from '@jeiger/contracts';

/** What one module tells the registry about the number it owns. */
export interface ProfileStatContributor {
  /** The key `profile.visible_stats` names — `member_since`, `rsvp_count`… */
  readonly key: string;
  /**
   * The value for one account, or `null` when there is nothing to show.
   *
   * A string because the three statistics are not one type — a date and two
   * counts — and because a client renders this rather than computing with it.
   */
  valueFor(userId: string): Promise<string | null>;
}

@Injectable()
export class ProfileStatRegistry {
  private readonly logger = new Logger(ProfileStatRegistry.name);
  private readonly contributors = new Map<string, ProfileStatContributor>();

  /**
   * Called by an owning module in its own `onModuleInit`.
   *
   * Registering twice throws rather than overwriting: two modules each
   * believing they own `review_count` would silently give one of them the last
   * word, and which one would depend on module initialisation order.
   */
  register(contributor: ProfileStatContributor): void {
    if (this.contributors.has(contributor.key)) {
      throw new Error(
        `Profile statistic "${contributor.key}" is already claimed. Two modules cannot own one number.`,
      );
    }
    this.contributors.set(contributor.key, contributor);
    this.logger.log(`Registered profile statistic "${contributor.key}"`);
  }

  /** Which keys are claimed. Read by the tests and by the admin console. */
  claimed(): string[] {
    return [...this.contributors.keys()].toSorted();
  }

  /**
   * The statistics to render for one account, in the configured order.
   *
   * `visible` comes from `profile.visible_stats`; a key listed there that
   * nobody contributed is skipped, and a key contributed but not listed is not
   * served. Both directions are deliberate — the catalogue of what *exists* is
   * code, and what is *published* is an administrator's decision.
   */
  async statsFor(userId: string, visible: readonly string[]): Promise<ProfileStat[]> {
    const resolved = await Promise.all(
      visible.map(async (key) => {
        const contributor = this.contributors.get(key);
        if (contributor === undefined) return null;

        try {
          const value = await contributor.valueFor(userId);
          return value === null ? null : { key, value };
        } catch (error) {
          this.logger.error(
            `profile statistic "${key}" could not answer for ${userId} and was omitted: ` +
              (error instanceof Error ? error.message : String(error)),
          );
          return null;
        }
      }),
    );

    return resolved.filter((stat): stat is ProfileStat => stat !== null);
  }
}
