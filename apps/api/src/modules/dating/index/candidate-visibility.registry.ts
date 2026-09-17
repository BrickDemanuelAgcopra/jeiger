/* oxlint-disable no-await-in-loop -- contributors run one at a time on purpose: the
   failure policy is per contributor, and the number of them is the number of modules. */
/**
 * "May this person appear in anybody's candidates right now?" — the half of
 * that question this task cannot answer (P65 · `DATE-2`; ADR-073 §3).
 *
 * Date Mode is `profiles.dating_enabled`, read through `DATING_PROFILES`. The
 * prompt also names Snooze and Incognito as hard filters, and both are
 * `DATE-7`/`SOC-2`'s (P71): their storage does not exist yet, and a later mode
 * may add a third reason. So it is the contributor pattern
 * (`LeaderboardVisibilityRegistry`): a service registers one hook in its own
 * `onModuleInit`, and the document builder asks every hook and unions the
 * answers into `searchable: false`.
 *
 * **A hook that throws hides everyone it was asked about.** A person who
 * snoozed has asked not to be shown, and an outage in the module that knows
 * so must not show them; the cost — one reindex page hidden until the next —
 * is repaired by the next write or reindex.
 */

import { Injectable, Logger } from '@nestjs/common';

export interface CandidateVisibilityContributor {
  /** For logs and `claimed()` — `'snooze'`, `'incognito'` for P71. */
  readonly name: string;
  /** The subset of `userIds` this contributor says must not be shown. */
  hiddenAmong(userIds: readonly string[]): Promise<ReadonlySet<string>>;
}

@Injectable()
export class CandidateVisibilityRegistry {
  private readonly logger = new Logger(CandidateVisibilityRegistry.name);
  private readonly contributors = new Map<string, CandidateVisibilityContributor>();

  register(contributor: CandidateVisibilityContributor): void {
    if (this.contributors.has(contributor.name)) {
      throw new Error(
        `a candidate-visibility contributor named "${contributor.name}" is already registered`,
      );
    }
    this.contributors.set(contributor.name, contributor);
    this.logger.log(`Registered candidate-visibility contributor "${contributor.name}"`);
  }

  /** The contributors' names, sorted. Empty means only Date Mode applies. */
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
          `candidate-visibility contributor "${contributor.name}" failed; hiding all ` +
            `${userIds.length} account(s) it was asked about: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
        for (const id of userIds) hidden.add(id);
      }
    }
    return hidden;
  }
}
