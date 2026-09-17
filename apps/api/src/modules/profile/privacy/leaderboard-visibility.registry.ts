/* oxlint-disable no-await-in-loop -- contributors run one at a time on purpose: the
   failure policy is per contributor, and the number of them is the number of modules. */
/**
 * "May this person be listed on a public leaderboard?" — the half of that
 * question `modules/profile` cannot answer alone (`RPS-7`; P64, ADR-072).
 *
 * The opt-out is this module's (`privacy.hideFromLeaderboard`). Incognito is
 * `SOC-2`'s and lives in `modules/dating` (P71), which reading from here would
 * be the boundary violation CLAUDE.md names; and a later mode may add a third
 * reason nobody has thought of. So it is the contributor pattern
 * (`ViewerRelationRegistry`): a module registers one hook in its own
 * `onModuleInit`, and `LeaderboardProfilesService` asks every hook and unions
 * the answers.
 *
 * **A hook that throws hides everyone it was asked about.** A dating-module
 * outage must not publish a name its owner chose to keep off the board; the
 * failure direction that shows less is the only acceptable one for a privacy
 * decision, and the cost — one board built a little short — is repaired by
 * the next run.
 */

import { Injectable, Logger } from '@nestjs/common';

export interface LeaderboardVisibilityContributor {
  /** For logs and `claimed()` — `'dating'` for P71's Incognito. */
  readonly name: string;
  /** The subset of `userIds` this contributor says must not be listed. */
  hiddenAmong(userIds: readonly string[]): Promise<ReadonlySet<string>>;
}

@Injectable()
export class LeaderboardVisibilityRegistry {
  private readonly logger = new Logger(LeaderboardVisibilityRegistry.name);
  private readonly contributors = new Map<string, LeaderboardVisibilityContributor>();

  register(contributor: LeaderboardVisibilityContributor): void {
    if (this.contributors.has(contributor.name)) {
      throw new Error(
        `a leaderboard-visibility contributor named "${contributor.name}" is already registered`,
      );
    }
    this.contributors.set(contributor.name, contributor);
    this.logger.log(`Registered leaderboard-visibility contributor "${contributor.name}"`);
  }

  /** The contributors' names, sorted. Empty means only the opt-out applies. */
  claimed(): string[] {
    return [...this.contributors.keys()].toSorted();
  }

  /** The union of every contributor's answer; a throwing one answers "all of them". */
  async hiddenAmong(userIds: readonly string[]): Promise<Set<string>> {
    const hidden = new Set<string>();
    if (userIds.length === 0) return hidden;

    for (const contributor of this.contributors.values()) {
      try {
        for (const id of await contributor.hiddenAmong(userIds)) hidden.add(id);
      } catch (error) {
        this.logger.warn(
          `leaderboard-visibility contributor "${contributor.name}" failed; hiding all ` +
            `${userIds.length} account(s) it was asked about: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
        for (const id of userIds) hidden.add(id);
      }
    }
    return hidden;
  }
}
