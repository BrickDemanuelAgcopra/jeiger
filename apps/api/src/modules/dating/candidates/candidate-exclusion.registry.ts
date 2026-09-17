/* oxlint-disable no-await-in-loop -- contributors run one at a time on purpose: a
   throwing contributor fails the page, and the number of them is small. */
/**
 * "Whom must this viewer never be shown?" — the part of PDD §10's hard
 * filter ("not blocked/passed/matched") that later prompts own
 * (P65 · `DATE-2`; ADR-073 §4).
 *
 * Blocks are built into the engine through `SOCIAL_GRAPH`. Passed is P66's
 * (`swipe_actions`) and matched is P67's (`matches`), both this module's
 * later tables; each registers one hook here in its own `onModuleInit`, and
 * the engine unions the answers into the query's `must_not` and again into
 * the page it serves from cache.
 *
 * **A hook that throws fails the page** — the opposite of the visibility
 * registry's policy, and for the same reason: showing a person somebody
 * passed on or matched with cannot be taken back, while a candidate page
 * that answers 503 for the length of an outage loads later.
 */

import { Injectable, Logger } from '@nestjs/common';

export interface CandidateExclusionContributor {
  /** For logs and `claimed()` — `'swipes'` for P66, `'matches'` for P67. */
  readonly name: string;
  /** Every account this viewer must not be shown, by this contributor's rule. */
  excludedIdsFor(viewerId: string): Promise<readonly string[]>;
}

@Injectable()
export class CandidateExclusionRegistry {
  private readonly logger = new Logger(CandidateExclusionRegistry.name);
  private readonly contributors = new Map<string, CandidateExclusionContributor>();

  register(contributor: CandidateExclusionContributor): void {
    if (this.contributors.has(contributor.name)) {
      throw new Error(
        `a candidate-exclusion contributor named "${contributor.name}" is already registered`,
      );
    }
    this.contributors.set(contributor.name, contributor);
    this.logger.log(`Registered candidate-exclusion contributor "${contributor.name}"`);
  }

  claimed(): string[] {
    return [...this.contributors.keys()].toSorted();
  }

  /** The union of every contributor's answer. Throws when any contributor does. */
  async excludedIdsFor(viewerId: string): Promise<Set<string>> {
    const excluded = new Set<string>();
    for (const contributor of this.contributors.values()) {
      for (const id of await contributor.excludedIdsFor(viewerId)) excluded.add(id);
    }
    return excluded;
  }
}
