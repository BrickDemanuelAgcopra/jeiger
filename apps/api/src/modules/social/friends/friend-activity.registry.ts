/**
 * "What have my friends been doing?" — a question `modules/social` cannot
 * answer on its own.
 *
 * Feature map §19 row 1 asks for "friends' event activity". Events are P43's
 * table, groups are P42's, and reviews are P22's; this module knows only *who*
 * somebody's friends are. Reading those tables from here is the boundary
 * violation CLAUDE.md names outright, and enumerating them here in advance
 * would mean editing this file every time another module has something to
 * contribute.
 *
 * So it is the contributor pattern again, in its many-sources form — closer to
 * `ViewerRelationRegistry` than to `MediaOwnerRegistry`, because activity is
 * gathered from *every* contributor rather than routed to the one that claims a
 * key.
 *
 * **Nothing is registered today, and the endpoint says so honestly.** It returns
 * an empty list rather than a placeholder, and `claimed()` reports whether
 * anything can contribute at all — so "no activity" and "no module has
 * registered" are distinguishable by a test and by an operator, which is the
 * property that stops an empty feature from looking like a working one.
 *
 * A contributor that throws is skipped, not fatal: one module's outage should
 * cost its own rows in a combined feed, not the whole feed.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { FriendActivity } from '@jeiger/contracts';

/** What one module contributes to a friend activity feed. */
export interface FriendActivityContributor {
  /** For logs and `claimed()` — `'event'` for P43, `'group'` for P42. */
  readonly name: string;
  /**
   * The most recent things these accounts did that this module knows about.
   *
   * The contributor applies its *own* visibility rules: a private group's
   * activity is the group module's business, and this registry has no way to
   * judge it. `limit` is a hint — returning more is wasteful, returning fewer
   * is fine.
   */
  recentFor(userIds: readonly string[], limit: number): Promise<readonly FriendActivity[]>;
}

@Injectable()
export class FriendActivityRegistry {
  private readonly logger = new Logger(FriendActivityRegistry.name);
  private readonly contributors: FriendActivityContributor[] = [];

  register(contributor: FriendActivityContributor): void {
    this.contributors.push(contributor);
    this.logger.log(`Registered friend-activity contributor "${contributor.name}"`);
  }

  /** The contributors' names. Empty means the activity feed is empty by construction. */
  claimed(): string[] {
    return this.contributors.map((contributor) => contributor.name).toSorted();
  }

  /**
   * Everything every contributor has, newest first, truncated to `limit`.
   *
   * Contributors are asked in parallel — unlike `ViewerRelationRegistry`, where
   * the first `true` settles the question, every source here contributes to the
   * same answer and none of them can short-circuit another.
   */
  async collect(userIds: readonly string[], limit: number): Promise<readonly FriendActivity[]> {
    if (this.contributors.length === 0 || userIds.length === 0) return [];

    const results = await Promise.all(
      this.contributors.map(async (contributor) => {
        try {
          return await contributor.recentFor(userIds, limit);
        } catch (error) {
          this.logger.error(
            `friend-activity contributor "${contributor.name}" failed: ` +
              (error instanceof Error ? error.message : String(error)),
          );
          return [];
        }
      }),
    );

    return results
      .flat()
      .toSorted((left, right) => right.occurredAt.localeCompare(left.occurredAt))
      .slice(0, limit);
  }
}
