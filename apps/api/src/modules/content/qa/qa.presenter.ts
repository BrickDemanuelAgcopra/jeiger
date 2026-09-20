/**
 * Rows to wire shapes, in a fixed number of reads (P83a · `QA-1`; ADR-091).
 *
 * The `EventComments.present()` arrangement: one batched name lookup, one
 * batched vote lookup, one batched follow lookup, one role read — then a pure
 * per-row projection. A presenter that asked per row would issue a query per
 * answer on a page that renders sixty of them.
 *
 * ## The two things this decides that a row does not hold
 *
 * **The author's label.** §20's "owner indicator" and "role labeling" are
 * resolved from `RbacService.assignmentsAt(businessId)` — everyone who holds a
 * role *at this listing right now* — rather than from a column written when
 * the answer was. A frozen label keeps calling somebody "Owner" after they
 * have sold the business, which is the one direction in which a wrong label
 * misleads a reader about who is talking (PRD §12 q560).
 *
 * The label is the **role's** catalogue label, never `user_roles.job_title`:
 * a job title is free text a business writes about its own staff, and
 * "Independent Reviewer" beside an answer on the business's own page would be
 * a claim JEIGER made on its behalf.
 *
 * **What the viewer may do.** Four booleans per post, so a client renders
 * buttons it can press rather than buttons that 403. `canVote` is false on
 * your own answer, because a counter somebody can move for themselves is a
 * ranking signal they can manufacture — `ReviewService.vote`'s reasoning, and
 * the same refusal is enforced in the service, not only drawn here.
 */

import { Injectable, Inject, Optional } from '@nestjs/common';
import {
  compareQaAnswers,
  roleDefinition,
  visibleBody,
  type QaAnswer,
  type QaAuthor,
  type QaQuestion,
} from '@jeiger/contracts';

import type { Principal } from '../../identity/identity.types.js';
import { RbacService } from '../../config/rbac/rbac.service.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import type { BusinessAnswerRow, BusinessQuestionRow } from './entities/qa.entity.js';
import { QaStore } from './qa.store.js';

/** What the presenter needs that it cannot work out from the rows. */
export interface QaPresentContext {
  readonly viewer: Principal | null;
  readonly businessId: string;
  /** False when the listing's category has no Q&A, so nothing offers an answer box. */
  readonly canAnswer: boolean;
}

/** One person's standing at the listing being asked about. */
interface AuthorRole {
  readonly roleLabel: string | null;
  readonly isOwner: boolean;
}

const NO_ROLE: AuthorRole = { roleLabel: null, isOwner: false };

@Injectable()
export class QaPresenter {
  constructor(
    private readonly store: QaStore,
    private readonly rbac: RbacService,
    /*
     * Optional for the reason `PortfolioAiService`'s engine is: `ContentModule`
     * is also in `indexer.module.ts`, which has no `ProfileModule`. The indexer
     * never presents a question, so an absent lookup is simply "no display
     * names" rather than a composition root that will not start.
     */
    @Optional() @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup | null,
  ) {}

  async present(
    questions: readonly BusinessQuestionRow[],
    answers: readonly BusinessAnswerRow[],
    context: QaPresentContext,
  ): Promise<QaQuestion[]> {
    const viewerId = context.viewer?.id ?? null;
    const authorIds = [
      ...new Set(
        [...questions, ...answers]
          .map((row) => row.authorId)
          .filter((id): id is string => id !== null),
      ),
    ];

    const [displayNames, roles, voted, followed, canModerate] = await Promise.all([
      this.names === null || authorIds.length === 0
        ? Promise.resolve(new Map<string, string>())
        : this.names.displayNamesOf(authorIds),
      this.rolesAt(context.businessId),
      viewerId === null
        ? Promise.resolve(new Set<string>())
        : this.store.votedAmong(
            viewerId,
            answers.map((answer) => answer.id),
          ),
      viewerId === null
        ? Promise.resolve(new Set<string>())
        : this.store.followedAmong(
            viewerId,
            questions.map((question) => question.id),
          ),
      viewerId === null
        ? Promise.resolve(false)
        : this.rbac.can(viewerId, 'permission.content.moderate'),
    ]);

    const authorOf = (authorId: string | null, status: string): QaAuthor | null => {
      // A tombstone names nobody: the words are gone and so is the byline.
      if (authorId === null || status !== 'published') return null;
      const role = roles.get(authorId) ?? NO_ROLE;
      return {
        id: authorId,
        displayName: displayNames.get(authorId) ?? null,
        roleLabel: role.roleLabel,
        isOwner: role.isOwner,
      };
    };

    const byQuestion = new Map<string, QaAnswer[]>();
    for (const answer of answers) {
      const projected: QaAnswer = {
        id: answer.id,
        questionId: answer.questionId,
        author: authorOf(answer.authorId, answer.status),
        body: visibleBody(answer.status, answer.body),
        status: answer.status,
        helpfulCount: answer.helpfulCount,
        votedHelpful: voted.has(answer.id),
        canEdit: viewerId !== null && answer.authorId === viewerId && answer.status === 'published',
        canDelete:
          viewerId !== null && answer.authorId === viewerId && answer.status === 'published',
        canModerate,
        canVote:
          viewerId !== null && answer.authorId !== viewerId && answer.status === 'published',
        editedAt: answer.editedAt?.toISOString() ?? null,
        createdAt: answer.createdAt.toISOString(),
      };
      const list = byQuestion.get(answer.questionId) ?? [];
      list.push(projected);
      byQuestion.set(answer.questionId, list);
    }

    return questions.map((question) => ({
      id: question.id,
      businessId: question.businessId,
      author: authorOf(question.authorId, question.status),
      body: visibleBody(question.status, question.body),
      status: question.status,
      answerCount: question.answerCount,
      followedByViewer: followed.has(question.id),
      canEdit:
        viewerId !== null && question.authorId === viewerId && question.status === 'published',
      canDelete:
        viewerId !== null && question.authorId === viewerId && question.status === 'published',
      canModerate,
      canAnswer: context.canAnswer && viewerId !== null && question.status === 'published',
      editedAt: question.editedAt?.toISOString() ?? null,
      createdAt: question.createdAt.toISOString(),
      /*
       * Re-sorted here as well as in SQL. The store's `ORDER BY` is the same
       * rule, and this is the one place a reader can see that it is: two
       * spellings of "most helpful first" is exactly what `compareQaAnswers`
       * exists to prevent.
       */
      answers: (byQuestion.get(question.id) ?? []).toSorted(compareQaAnswers),
    }));
  }

  /**
   * Everyone holding a role at this listing, collapsed to one label each.
   *
   * The owner wins over every other role: somebody who is both the owner and
   * the marketing contact is "Owner", because that is the distinction a reader
   * needs and the rest is detail. A person with several non-owner roles gets
   * the first the catalogue knows about, which is a stable choice rather than
   * whichever row the database returned first.
   *
   * Never throws: a role read that failed would otherwise take a public page
   * down, and an unlabelled answer is a smaller wrong than no page.
   */
  private async rolesAt(businessId: string): Promise<ReadonlyMap<string, AuthorRole>> {
    let assignments;
    try {
      assignments = await this.rbac.assignmentsAt(businessId);
    } catch {
      return new Map();
    }

    const roles = new Map<string, AuthorRole>();
    for (const assignment of assignments) {
      const existing = roles.get(assignment.userId);
      if (existing?.isOwner === true) continue;
      if (assignment.role === 'business.owner') {
        roles.set(assignment.userId, { roleLabel: 'Owner', isOwner: true });
        continue;
      }
      if (existing !== undefined) continue;
      const label = roleDefinition(assignment.role)?.label ?? null;
      roles.set(assignment.userId, { roleLabel: label, isOwner: false });
    }
    return roles;
  }
}
