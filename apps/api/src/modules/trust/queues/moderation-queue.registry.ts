/* oxlint-disable no-await-in-loop -- `board` runs one queue at a time: a
   handful of them, each one indexed count. Parallelising would buy nothing and
   would make the board's order depend on timing. */
/**
 * The approval queues that are not cases — feature map §31 row 5.
 *
 * > "Group approval queue & business submission queue | Queues with policy
 * > scan"
 *
 * These two are **not** moderation cases and turning them into cases would be
 * wrong: a business submission and a group awaiting approval are items in a
 * *workflow* their own module owns, with their own decision endpoints, their
 * own audit rows and their own state machines. `modules/business` shipped
 * `/admin/business-submissions` in P19 and P42 will ship the group one.
 *
 * What §31 asks for is that Trust & Safety can *see* them in one place beside
 * the case queues, and that a policy scan annotates them. So this is a
 * **registry**, the sixth in the codebase after `ModeEligibilityRegistry`,
 * `GeoEligibilityRegistry`, `DataRightsRegistry`, `MediaOwnerRegistry` and
 * `ContentSubjectRegistry`, and it follows their contract exactly: the module
 * that owns the queue registers a contributor in its own `onModuleInit`, and a
 * queue nobody has claimed simply is not there.
 *
 * **It offers a count and a link, and no decision.** `decide` is deliberately
 * absent from the contributor interface. A queue's decision lives behind that
 * module's own permission — `permission.business.verify` for a submission — and
 * a decision route here would be a second door into it with a different guard.
 * The registry answers "what is waiting, and where do I go", which is what a
 * unified board needs.
 *
 * **A contributor that throws is reported, not swallowed.** Unlike
 * `ContentSubjectRegistry`, where a failure has to become a denial, a failure
 * here is a *panel that could not load*, and telling the reviewer that is
 * strictly better than showing them a zero. Feature map §31's board is a
 * to-do list, and a to-do list that silently omits work is worse than one that
 * says a section is broken.
 */

import { Injectable, Logger } from '@nestjs/common';

/** What one owning module tells the board. */
export interface ModerationQueueContributor {
  /** Stable key — `business_submissions`, `group_approvals`. */
  readonly queue: string;
  /** What a reviewer sees as the section heading. */
  readonly label: string;
  /**
   * The permission that opens it, from `packages/contracts/src/rbac.ts`.
   *
   * The board asks `RbacService` about it before calling `pending`, so a
   * reviewer never sees a count for a desk they cannot work — which would be a
   * disclosure of how much work exists somewhere they have no business
   * looking.
   */
  readonly permission: string;
  /** Where the console sends them. The owning module's own route. */
  readonly path: string;
  /** How many items are waiting. */
  pending(): Promise<number>;
}

/** One section of the board. */
export interface ModerationQueueSummary {
  readonly queue: string;
  readonly label: string;
  readonly path: string;
  /** Null when the contributor could not answer — see the header. */
  readonly pending: number | null;
  readonly error: string | null;
}

@Injectable()
export class ModerationQueueRegistry {
  private readonly logger = new Logger(ModerationQueueRegistry.name);
  private readonly contributors = new Map<string, ModerationQueueContributor>();

  /**
   * Called by an owning module in its own `onModuleInit`.
   *
   * Registering the same key twice is a wiring mistake — two modules each
   * believing they own the submission queue would give one of them the last
   * word silently — so it throws, as `MediaOwnerRegistry` and
   * `ContentSubjectRegistry` do.
   */
  register(contributor: ModerationQueueContributor): void {
    if (this.contributors.has(contributor.queue)) {
      throw new Error(
        `Moderation queue "${contributor.queue}" is already claimed. Two modules cannot own one queue.`,
      );
    }
    this.contributors.set(contributor.queue, contributor);
    this.logger.log(`Registered moderation queue "${contributor.queue}"`);
  }

  /** Which queues are claimed, and by what permission. Read by the board and by tests. */
  claimed(): readonly ModerationQueueContributor[] {
    return [...this.contributors.values()].toSorted((a, b) => a.queue.localeCompare(b.queue));
  }

  /**
   * The board, narrowed to what this operator may work.
   *
   * @param may answers whether the caller holds a permission. Passed in rather
   * than injected so this class stays free of `RbacService` — the registry's
   * job is to know what exists, and who may see it is the console's.
   */
  async board(may: (permission: string) => Promise<boolean>): Promise<ModerationQueueSummary[]> {
    const summaries: ModerationQueueSummary[] = [];

    for (const contributor of this.claimed()) {
      if (!(await may(contributor.permission))) continue;

      try {
        const pending = await contributor.pending();
        summaries.push({
          queue: contributor.queue,
          label: contributor.label,
          path: contributor.path,
          pending,
          error: null,
        });
      } catch (error) {
        this.logger.error(
          `moderation queue "${contributor.queue}" could not report its backlog: ${messageOf(error)}`,
        );
        summaries.push({
          queue: contributor.queue,
          label: contributor.label,
          path: contributor.path,
          pending: null,
          error: 'unavailable',
        });
      }
    }

    return summaries;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
