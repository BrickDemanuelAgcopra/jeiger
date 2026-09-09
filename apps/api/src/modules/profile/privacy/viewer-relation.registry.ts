/**
 * "Has this viewer matched with this profile?" — a question `modules/profile`
 * cannot answer.
 *
 * `matches` is P65's table, and `profile_field_values.visibility` has a value
 * that depends on it (`matches`). Reading that table from here is the boundary
 * violation CLAUDE.md names outright, and hard-coding "nobody is a match" would
 * make field-level privacy's middle setting quietly equivalent to `hidden`
 * forever, with nothing saying so.
 *
 * So it is the contributor pattern again: P65 registers one hook in its own
 * `onModuleInit`, and until it does, **every viewer but the owner is a
 * stranger**. That is the failure direction that shows less, which is the only
 * acceptable one for a privacy decision — and it is *visible*: `claimed()` says
 * whether anything answers the question, so the absence is a fact a test and an
 * operator can both check rather than a silent default.
 *
 * A hook that throws is a stranger too. A dating-module outage must not publish
 * a `matches`-visibility answer to somebody who is not one.
 */

import { Injectable, Logger } from '@nestjs/common';

/** What a contributor answers about two accounts. */
export interface ViewerRelationContributor {
  /** For logs and `claimed()` — `'dating'` for P65, `'social'` for P24. */
  readonly name: string;
  /**
   * Whether `viewerId` and `ownerId` are matched. Never called with equal ids.
   *
   * Optional, because the two contributors this seam expects answer different
   * halves: P65 owns `matches` and P24 owns `blocks`, and neither should have
   * to implement the other's question to register.
   */
  isMatch?(viewerId: string, ownerId: string): Promise<boolean>;
  /**
   * Whether either account has blocked the other (`SOC-1`, P24).
   *
   * Declared here rather than added later because a preview endpoint that
   * ignores blocks is a privacy hole, and the alternative to a seam is P24
   * reworking every read in this module. Until something registers it, nobody
   * is blocked — which is true today, there being no blocks.
   */
  isBlocked?(viewerId: string, ownerId: string): Promise<boolean>;
}

@Injectable()
export class ViewerRelationRegistry {
  private readonly logger = new Logger(ViewerRelationRegistry.name);
  private readonly contributors: ViewerRelationContributor[] = [];

  register(contributor: ViewerRelationContributor): void {
    this.contributors.push(contributor);
    this.logger.log(`Registered viewer-relation contributor "${contributor.name}"`);
  }

  /** The contributors' names. Empty means nothing can resolve `match` yet. */
  claimed(): string[] {
    return this.contributors.map((contributor) => contributor.name).toSorted();
  }

  /**
   * Is any contributor willing to say these two are matched?
   *
   * `some`, not `every`: a match is a relation that exists or does not, and a
   * second contributor would be another way of being connected rather than a
   * second condition on the same one. A contributor that throws is skipped, so
   * the answer degrades to `stranger`.
   */
  async isMatch(viewerId: string, ownerId: string): Promise<boolean> {
    return this.any('isMatch', viewerId, ownerId, false);
  }

  /**
   * Has either account blocked the other?
   *
   * The failure direction is the opposite of `isMatch`'s and deliberately so:
   * a contributor that cannot answer makes this **true**, because serving a
   * profile to somebody who blocked its owner — or who its owner blocked — is
   * the outcome that cannot be taken back, while refusing one for the length of
   * an outage is a page that loads again later.
   */
  async isBlocked(viewerId: string, ownerId: string): Promise<boolean> {
    return this.any('isBlocked', viewerId, ownerId, true);
  }

  private async any(
    question: 'isMatch' | 'isBlocked',
    viewerId: string,
    ownerId: string,
    onError: boolean,
  ): Promise<boolean> {
    for (const contributor of this.contributors) {
      const ask = contributor[question];
      if (ask === undefined) continue;

      try {
        // Sequential on purpose: the first `true` settles it, and `Promise.all`
        // would ask every contributor a question that has already been answered
        // — including, for `isBlocked`, one whose failure would refuse the read.
        // eslint-disable-next-line no-await-in-loop
        if (await ask.call(contributor, viewerId, ownerId)) return true;
      } catch (error) {
        this.logger.error(
          `viewer-relation contributor "${contributor.name}" could not answer ${question}: ` +
            (error instanceof Error ? error.message : String(error)),
        );
        if (onError) return true;
      }
    }
    return false;
  }
}
