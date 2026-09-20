/**
 * "What taxonomy does this viewer care about?" — the `interest` term's only
 * source (`SRCH-4`; P83c, ADR-093).
 *
 * `SearchDocumentRegistry`'s sibling, and the second contributor seam on this
 * module. The shape is the same and so is the argument: `modules/search` may
 * not read another module's tables, and the fact that somebody belongs to a
 * hiking group or is going to a pottery evening is `modules/group`'s row and
 * `modules/rsvp`'s row. So the module that owns the record registers in its own
 * `onModuleInit` and answers one question about one account.
 *
 * ```ts
 * onModuleInit(): void {
 *   this.affinity.register({
 *     name: 'group',
 *     affinityOf: async (userId) => ({ categoryIds: [], topicIds: … }),
 *   });
 * }
 * ```
 *
 * ## A registry rather than a port, for `EventAttendanceRegistry`'s reason
 *
 * `SearchModule` runs in `indexer` too, and the indexer has no business
 * constructing `GroupModule`. A port injected here would have to be
 * `@Optional()` in one composition root and required in the other; a registry
 * is simply empty in the process where nobody contributed, and an empty
 * registry is a correct answer — the indexer runs no query, so it never asks.
 *
 * ## The two vocabularies are the index's, not the contributor's
 *
 * A contributor answers in **taxonomy category ids and topic ids**, because
 * those are the two fields a `SearchDocument` actually carries. A profile's
 * `interests` are `content_catalog_items` keys, which is a *third* vocabulary
 * with no mapping to either — so `PROFILE_ATTRIBUTES.ownInterestsOf`, which the
 * ads auction matches against an advertiser's own interest list, is deliberately
 * **not** a contributor here. Bridging the two is an administrator mapping
 * nobody has designed (PRD §12 q573), and guessing that a topic slug equals an
 * interest key would silently rank on a coincidence.
 *
 * ## A contributor that throws is left out
 *
 * `EventAttendanceRegistry`'s posture rather than `GroupSignalRegistry`'s, and
 * the difference is what the failure costs. A reputation computed with a source
 * missing is a *wrong score* and a badge revoked on an outage, so that registry
 * rejects. A ranking computed with a source missing is a slightly less personal
 * ordering of a result list that is otherwise entirely correct — and the
 * alternative is a directory that stops answering because one module is down.
 * So a throw is logged and dropped, which is the same answer as a viewer who
 * simply has no affinity yet.
 */

import { Injectable, Logger } from '@nestjs/common';

/**
 * What one contributor knows about one account.
 *
 * Ids rather than slugs or names, because that is what the documents carry and
 * what a `terms` clause matches. Either list may be empty; a contributor with
 * nothing to say returns two empty arrays rather than throwing.
 */
export interface ViewerAffinity {
  /** Taxonomy category ids — businesses and products. */
  readonly categoryIds: readonly string[];
  /** Taxonomy topic ids — groups and events. */
  readonly topicIds: readonly string[];
}

export const EMPTY_VIEWER_AFFINITY: ViewerAffinity = Object.freeze({
  categoryIds: Object.freeze([]) as readonly string[],
  topicIds: Object.freeze([]) as readonly string[],
});

export interface ViewerAffinityContributor {
  /** A name for the log line and the duplicate check — `group`, `event`. */
  readonly name: string;
  /** What this module's rows say this account cares about. */
  affinityOf(userId: string): Promise<ViewerAffinity>;
}

@Injectable()
export class ViewerAffinityRegistry {
  private readonly logger = new Logger(ViewerAffinityRegistry.name);
  private readonly contributors = new Map<string, ViewerAffinityContributor>();

  register(contributor: ViewerAffinityContributor): void {
    if (this.contributors.has(contributor.name)) {
      throw new Error(`Viewer affinity source "${contributor.name}" is already registered.`);
    }
    this.contributors.set(contributor.name, contributor);
  }

  /** Which sources this process carries. For the boot log and the wiring test. */
  names(): string[] {
    return [...this.contributors.keys()].toSorted((left, right) => left.localeCompare(right));
  }

  /**
   * The union of every contributor's answer, de-duplicated and **sorted**.
   *
   * Sorted because the result is hashed into the search cursor's fingerprint: a
   * union assembled in whatever order `Promise.all` settled would produce a
   * different signature on every request, and every cursor would be stale
   * before the reader could use it.
   */
  async affinityOf(userId: string): Promise<ViewerAffinity> {
    const answers = await Promise.all(
      [...this.contributors.values()].map(async (contributor) => {
        try {
          return await contributor.affinityOf(userId);
        } catch (error) {
          this.logger.error(
            `affinity source "${contributor.name}" could not answer for ${userId}: ` +
              (error instanceof Error ? error.message : String(error)),
          );
          return EMPTY_VIEWER_AFFINITY;
        }
      }),
    );

    return {
      categoryIds: unique(answers.flatMap((answer) => answer.categoryIds)),
      topicIds: unique(answers.flatMap((answer) => answer.topicIds)),
    };
  }
}

function unique(ids: readonly string[]): string[] {
  return [...new Set(ids)].toSorted((left, right) => left.localeCompare(right));
}
