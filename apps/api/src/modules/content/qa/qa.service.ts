/**
 * Business Q&A — every decision (P83a · `QA-1`; feature map §20; ADR-091).
 *
 * ## What has to be true before anybody may ask
 *
 * Four questions, in this order, and each is a different kind of no:
 *
 * 1. **`business_qa`** — the flag, off on a fresh deployment. A platform-wide
 *    switch, asked with `FlagsService.isOn` rather than through `can()`,
 *    because the flag gates no feature key: §29's matrix sells no Q&A tier and
 *    asking, answering and voting are things every account does. (P82b's rule:
 *    a flag with an empty `gates` list has nobody to ask it, so the service
 *    must.)
 * 2. **The listing is visible** — `ContentSubjectRegistry.isVisible`, which is
 *    the same answer the review composer and the media gallery get. An
 *    unpublished listing is a 404, not a 403: a draft's existence is not
 *    public.
 * 3. **Its category has Q&A** — `qa.enabled_categories` resolved against the
 *    listing's category paths by `qaCategoryAllows`. §20's "Enable by
 *    category", and deliberately not `TAX-4`'s machinery — see the config key.
 * 4. **The person has not exhausted `qa.limits`** — counted from the rows, so
 *    a restart cannot hand somebody a fresh allowance.
 *
 * Reading needs 1–2 and not 3: turning a category off should stop *new*
 * questions, not hide the answers people already gave. Writing needs all four.
 *
 * ## The two rules a row cannot hold
 *
 * **A tombstone keeps the thread standing.** Deleting a question that has
 * answers leaves a bodiless row, because the answers hang off it and a hard
 * delete would take other people's words with it. Deleting one that nobody
 * answered removes it — P50's rule, and the `ON DELETE CASCADE` is what makes
 * the second case clean.
 *
 * **You cannot vote for yourself.** A helpful count somebody can move for
 * their own answer is a ranking signal they can manufacture. Refused here, not
 * only greyed out in the presenter.
 *
 * ## The notice
 *
 * One trigger per recipient (P60), because the sentence differs: the asker is
 * told their question was answered and a follower that one they follow was.
 * Each is enqueued on its own, so one failure cannot silence the other, and
 * each is sent **after the transaction commits** — a notification composed
 * inside a row lock holds a pooled connection while it talks to Redis.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  qaCategoryAllowsAny,
  type ConfigContext,
  type QaLimits,
  type QaQuestion,
  type QaQuestionPage,
  type QaRules,
  type QaSort,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { NotificationsService } from '../../notification/notifications.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { TRUST_REPORTS, type TrustReportsPort } from '../../trust/reports/trust-reports.port.js';
import {
  BUSINESS_QA,
  type BusinessQaFacts,
  type BusinessQaPort,
} from '../../business/qa/business-qa.port.js';
import { ContentSubjectRegistry } from '../subjects/content-subject.registry.js';
import type { BusinessAnswerRow, BusinessQuestionRow } from './entities/qa.entity.js';
import { QaPresenter } from './qa.presenter.js';
import { QaStore, type QaPostKind } from './qa.store.js';

/**
 * Why a Q&A action was refused. A closed set, so a controller maps each to one
 * status rather than guessing from a message.
 *
 * - `not_found` — no such listing, question or answer, or it is not public.
 * - `disabled` — the `business_qa` flag is off.
 * - `category` — the listing's category has no Q&A section.
 * - `limit` — this account has written its allowance for the day.
 * - `not_author` — editing or deleting somebody else's post.
 * - `gone` — the post is a tombstone; there is nothing to edit or answer.
 * - `own_answer` — voting for your own answer.
 * - `too_long` — longer than `qa.limits` allows.
 */
export const QA_REFUSALS = [
  'not_found',
  'disabled',
  'category',
  'limit',
  'not_author',
  'gone',
  'own_answer',
  'too_long',
] as const;
export type QaRefusal = (typeof QA_REFUSALS)[number];

export class QaRefusedError extends Error {
  constructor(
    readonly reason: QaRefusal,
    detail: string,
  ) {
    super(detail);
    this.name = 'QaRefusedError';
  }
}

/** What every route resolves first: the listing, its rules and its context. */
export interface QaSubject {
  readonly facts: BusinessQaFacts;
  readonly context: ConfigContext;
  readonly limits: QaLimits;
  /** False when `qa.enabled_categories` excludes this listing's categories. */
  readonly categoryAllows: boolean;
}

const DAY_MS = 86_400_000;

@Injectable()
export class QaService {
  private readonly logger = new Logger(QaService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: QaStore,
    private readonly presenter: QaPresenter,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly subjects: ContentSubjectRegistry,
    private readonly categories: CategoryService,
    private readonly notifications: NotificationsService,
    @Inject(BUSINESS_QA) private readonly businesses: BusinessQaPort,
    /*
     * Optional for the reason `EventComments`' is: a report is filed with
     * Trust & Safety, and a composition root without `TrustModule` should
     * refuse to file rather than refuse to start.
     */
    @Optional() @Inject(TRUST_REPORTS) private readonly reports: TrustReportsPort | null = null,
  ) {}

  /* ------------------------------------------------------------- the subject */

  /**
   * Resolve the listing and its rules, or refuse.
   *
   * `requireCategory` is what separates reading from writing: a category
   * turned off stops new questions and leaves the existing ones readable.
   */
  async subjectFor(
    businessId: string,
    viewer: Principal | null,
    options: { requireCategory: boolean },
  ): Promise<QaSubject> {
    const facts = (await this.businesses.facts([businessId])).get(businessId);
    if (facts === undefined) throw new QaRefusedError('not_found', `No business ${businessId}`);

    const context: ConfigContext = facts.country === null ? {} : { region: facts.country };

    const enabled = await this.flags.isOn('business_qa', {
      ...(viewer === null ? {} : { userId: viewer.id }),
      ...(facts.country === null ? {} : { country: facts.country }),
    });
    if (!enabled) throw new QaRefusedError('disabled', 'Business Q&A is switched off');

    if (!(await this.subjects.isVisible('business', businessId, viewer))) {
      throw new QaRefusedError('not_found', `No business ${businessId}`);
    }

    const [enabledCategories, limits] = await Promise.all([
      this.config.get('qa.enabled_categories', context),
      this.config.get('qa.limits', context),
    ]);

    const categoryAllows = await this.categoryAllows(enabledCategories, facts);
    if (options.requireCategory && !categoryAllows) {
      throw new QaRefusedError('category', 'This category has no Q&A section');
    }

    return { facts, context, limits, categoryAllows };
  }

  /**
   * `qaCategoryAllowsAny` over the listing's categories.
   *
   * The paths are resolved one category at a time through `CategoryService`,
   * which is the only thing that knows the tree. An empty list short-circuits
   * before any of that — the common case, and the one where a Q&A read should
   * not cost a taxonomy query.
   */
  private async categoryAllows(
    enabledCategories: readonly string[],
    facts: BusinessQaFacts,
  ): Promise<boolean> {
    if (enabledCategories.length === 0) return true;
    const paths = await Promise.all(
      facts.categoryIds.map(async (categoryId) => {
        try {
          return await this.categories.ancestors(categoryId);
        } catch {
          // A category the taxonomy cannot resolve is a path we do not have,
          // which `qaCategoryAllows` reads as "no", the fail-closed direction.
          return [];
        }
      }),
    );
    return qaCategoryAllowsAny(enabledCategories, paths);
  }

  /* --------------------------------------------------------------- reading */

  /**
   * What a composer may not set — the rules a surface reads rather than copies.
   *
   * `requireCategory: false`, because this is a *read*: a listing whose
   * category has been turned off still shows the questions people asked before
   * it was, and the answer to "may I ask?" on that listing is `false` rather
   * than a 403. The flag being off is still a 503 from `subjectFor`, which is
   * right — a surface that cannot read the rules should not draw the section.
   */
  async rules(businessId: string, viewer: Principal | null): Promise<QaRules> {
    const subject = await this.subjectFor(businessId, viewer, { requireCategory: false });
    return {
      canAsk: subject.categoryAllows && viewer !== null,
      questionMax: subject.limits.questionMax,
      answerMax: subject.limits.answerMax,
    };
  }

  async list(
    businessId: string,
    viewer: Principal | null,
    page: { limit: number; offset: number; sort: QaSort },
  ): Promise<QaQuestionPage> {
    const subject = await this.subjectFor(businessId, viewer, { requireCategory: false });

    const filter = {
      businessId,
      limit: page.limit,
      offset: page.offset,
      includeTombstones: false,
    };
    const [questions, total] = await Promise.all([
      this.store.listQuestions(filter),
      this.store.countQuestions(filter),
    ]);

    const answers = await this.store.listAnswers(
      questions.map((question) => question.id),
      {
        sort: page.sort,
        perQuestion: subject.limits.answersPerQuestion,
        includeTombstones: false,
      },
    );

    const items = await this.presenter.present(questions, answers, {
      viewer,
      businessId,
      canAnswer: subject.categoryAllows,
    });
    return { items, total, hasMore: page.offset + questions.length < total };
  }

  /** One question with every answer it has. */
  async get(questionId: string, viewer: Principal | null): Promise<QaQuestion> {
    const question = await this.publishedQuestion(questionId);
    const subject = await this.subjectFor(question.businessId, viewer, {
      requireCategory: false,
    });

    const answers = await this.store.listAnswers([question.id], {
      sort: 'helpful',
      perQuestion: null,
      includeTombstones: false,
    });
    const [presented] = await this.presenter.present([question], answers, {
      viewer,
      businessId: question.businessId,
      canAnswer: subject.categoryAllows,
    });
    if (presented === undefined) throw new QaRefusedError('not_found', `No question ${questionId}`);
    return presented;
  }

  /* --------------------------------------------------------------- writing */

  async ask(businessId: string, principal: Principal, body: string): Promise<QaQuestion> {
    const subject = await this.subjectFor(businessId, principal, { requireCategory: true });
    this.assertLength(body, subject.limits.questionMax);
    await this.assertUnderLimit('business_questions', principal.id, subject.limits.questionsPerDay);

    const question = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.insertQuestion(
        { businessId, authorId: principal.id, body },
        manager,
      );
      // The author follows what they start — P50's q293, and what makes the
      // new-answer notice reach them without a second decision anywhere.
      await this.store.follow(row.id, principal.id, manager);
      return row;
    });

    return this.presentOne(question, [], principal, subject.categoryAllows);
  }

  async answer(questionId: string, principal: Principal, body: string): Promise<QaQuestion> {
    const question = await this.publishedQuestion(questionId);
    const subject = await this.subjectFor(question.businessId, principal, {
      requireCategory: true,
    });
    this.assertLength(body, subject.limits.answerMax);
    await this.assertUnderLimit('business_answers', principal.id, subject.limits.answersPerDay);

    await this.dataSource.transaction(async (manager) => {
      await this.store.insertAnswer(
        {
          questionId,
          businessId: question.businessId,
          authorId: principal.id,
          body,
        },
        manager,
      );
      await this.store.recomputeAnswerCount(questionId, manager);
      // A replier follows what they replied to (q293).
      await this.store.follow(questionId, principal.id, manager);
    });

    // After commit, and never failing the answer it announces.
    await this.announceAnswer(question, subject.facts, principal, body);
    return this.get(questionId, principal);
  }

  async edit(
    kind: QaPostKind,
    postId: string,
    principal: Principal,
    body: string,
  ): Promise<QaQuestion> {
    const post = await this.ownPost(kind, postId, principal);
    const subject = await this.subjectFor(post.businessId, principal, { requireCategory: false });
    this.assertLength(
      body,
      kind === 'question' ? subject.limits.questionMax : subject.limits.answerMax,
    );

    await this.dataSource.transaction(async (manager) =>
      this.store.updateBody(kind, postId, body, manager),
    );

    const questionId = kind === 'question' ? postId : (post as BusinessAnswerRow).questionId;
    return this.get(questionId, principal);
  }

  /**
   * The author withdrawing their own post.
   *
   * A question with answers becomes a bodiless tombstone so the answers keep
   * their place; one nobody answered is removed outright. An answer is always
   * a tombstone while its question stands, for the same reason a comment is:
   * the count beneath it and the thread's shape are other people's.
   */
  async remove(kind: QaPostKind, postId: string, principal: Principal): Promise<void> {
    const post = await this.ownPost(kind, postId, principal);

    await this.dataSource.transaction(async (manager) => {
      if (kind === 'question') {
        // Nobody answered it, so nothing hangs off it and it can simply go.
        if ((await this.store.countAnswers(post.id, manager)) === 0) {
          await this.store.deleteQuestion(post.id, manager);
          return;
        }
        await this.store.tombstone('question', post.id, manager);
        return;
      }

      await this.store.tombstone('answer', post.id, manager);
      await this.store.recomputeAnswerCount((post as BusinessAnswerRow).questionId, manager);
    });
  }

  /* ----------------------------------------------------------------- voting */

  /** Returns the answer's helpful count after the change. */
  async vote(answerId: string, principal: Principal, helpful: boolean): Promise<number> {
    const answer = await this.store.findAnswer(answerId);
    if (answer === null || answer.status !== 'published') {
      throw new QaRefusedError('not_found', `No answer ${answerId}`);
    }
    await this.subjectFor(answer.businessId, principal, { requireCategory: false });

    if (answer.authorId === principal.id) {
      throw new QaRefusedError('own_answer', 'You cannot vote for your own answer');
    }

    return this.dataSource.transaction(async (manager) =>
      helpful
        ? this.store.addVote(answerId, principal.id, manager)
        : this.store.removeVote(answerId, principal.id, manager),
    );
  }

  /* ---------------------------------------------------------------- follows */

  async setFollow(questionId: string, principal: Principal, following: boolean): Promise<void> {
    const question = await this.publishedQuestion(questionId);
    await this.subjectFor(question.businessId, principal, { requireCategory: false });

    if (following) await this.store.follow(questionId, principal.id);
    else await this.store.unfollow(questionId, principal.id);
  }

  /* ---------------------------------------------------------------- reports */

  /**
   * File a report with Trust & Safety, and keep no queue of our own.
   *
   * P50 gave event comments and group discussions a second reader, because an
   * organizer moderates their own event. A question is *about* the business,
   * so a queue on the business's console would let the subject of a complaint
   * make it disappear — which is why there is no `business_qa_reports` table
   * and why the only way a Q&A post comes down is a Trust & Safety decision
   * (PRD §12 q558).
   */
  async report(
    kind: QaPostKind,
    postId: string,
    principal: Principal,
    input: { reason: string; note?: string | undefined },
  ): Promise<{ caseId: string }> {
    const post =
      kind === 'question'
        ? await this.store.findQuestion(postId)
        : await this.store.findAnswer(postId);
    if (post === null) throw new QaRefusedError('not_found', `No ${kind} ${postId}`);

    const subject = await this.subjectFor(post.businessId, principal, { requireCategory: false });
    if (this.reports === null) {
      throw new QaRefusedError('not_found', 'Reporting is unavailable');
    }

    const filed = await this.reports.file(
      principal.id,
      {
        entityType: 'qa',
        entityId: postId,
        reason: input.reason,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
      subject.context,
    );
    return { caseId: filed.caseId };
  }

  /* ------------------------------------------------------------- moderation */

  /**
   * Take a post down. The Super Admin console's, and `trust.action`'s.
   *
   * `removed` rather than `deleted`, and the reason is kept on the row for the
   * author's appeal and shown to nobody — the `COMMUNITY_POST_STATUSES`
   * contract, third value.
   */
  async applyRemoval(
    kind: QaPostKind,
    postId: string,
    removedBy: string | null,
    reason: string,
    /**
     * Run inside the same transaction as the removal, for the audit row an
     * administrator's decision must carry (CLAUDE.md: `AuditService.record`
     * **inside its own transaction**). Not called when nothing was removed —
     * a redelivered `trust.action` writes no second receipt.
     */
    onApplied?: (manager: EntityManager) => Promise<void>,
  ): Promise<boolean> {
    return this.dataSource.transaction(async (manager) => {
      const removed = await this.store.markRemoved(kind, postId, removedBy, reason, manager);
      if (removed === null) return false;
      if (removed.questionId !== null) {
        await this.store.recomputeAnswerCount(removed.questionId, manager);
      }
      if (onApplied !== undefined) await onApplied(manager);
      return true;
    });
  }

  /* ---------------------------------------------------------------- helpers */

  private async publishedQuestion(questionId: string): Promise<BusinessQuestionRow> {
    const question = await this.store.findQuestion(questionId);
    if (question === null) throw new QaRefusedError('not_found', `No question ${questionId}`);
    if (question.status !== 'published') {
      throw new QaRefusedError('gone', 'This question has been withdrawn');
    }
    return question;
  }

  private async ownPost(
    kind: QaPostKind,
    postId: string,
    principal: Principal,
  ): Promise<BusinessQuestionRow | BusinessAnswerRow> {
    const post =
      kind === 'question'
        ? await this.store.findQuestion(postId)
        : await this.store.findAnswer(postId);
    if (post === null) throw new QaRefusedError('not_found', `No ${kind} ${postId}`);
    if (post.authorId !== principal.id) {
      throw new QaRefusedError('not_author', `Only the author may change their ${kind}`);
    }
    if (post.status !== 'published') {
      throw new QaRefusedError('gone', `This ${kind} has been withdrawn`);
    }
    return post;
  }

  private assertLength(body: string, max: number): void {
    if (body.length > max) {
      throw new QaRefusedError('too_long', `At most ${max} characters`);
    }
  }

  /**
   * A soft bound, and deliberately so.
   *
   * Counted before the write rather than under a lock, so two requests racing
   * the eleventh question can both pass. `qa.limits` is anti-spam — the number
   * is a working default nobody documented (q559) — and a per-account
   * advisory lock on every question to make it exact would serialise a public
   * write path to save one row. `QuotaService` is what a limit somebody *paid*
   * for goes through, and this is not one.
   */
  private async assertUnderLimit(
    postTable: 'business_questions' | 'business_answers',
    authorId: string,
    perDay: number,
  ): Promise<void> {
    const since = new Date(Date.now() - DAY_MS);
    const written = await this.store.writtenSince(postTable, authorId, since);
    if (written >= perDay) {
      throw new QaRefusedError('limit', 'You have reached your daily limit');
    }
  }

  private async presentOne(
    question: BusinessQuestionRow,
    answers: readonly BusinessAnswerRow[],
    viewer: Principal | null,
    canAnswer: boolean,
  ): Promise<QaQuestion> {
    const [presented] = await this.presenter.present([question], answers, {
      viewer,
      businessId: question.businessId,
      canAnswer,
    });
    if (presented === undefined) {
      throw new QaRefusedError('not_found', `No question ${question.id}`);
    }
    return presented;
  }

  /**
   * Tell the asker and every follower, one trigger each, after the commit.
   *
   * The actor is left out — nobody needs telling that they answered something
   * — and each trigger's idempotency key carries the recipient, so a retry of
   * the whole write enqueues each message once rather than one of them twice.
   *
   * Never throws: a notice that could not be composed must not undo an answer
   * that was written. `NotificationsService.trigger` enqueues and returns, so
   * this awaits a Redis write and not a provider.
   */
  private async announceAnswer(
    question: BusinessQuestionRow,
    facts: BusinessQaFacts,
    actor: Principal,
    body: string,
  ): Promise<void> {
    let recipients: string[];
    try {
      recipients = (await this.store.followerIds(question.id)).filter((id) => id !== actor.id);
    } catch (error) {
      this.logger.warn(`Could not resolve Q&A followers for ${question.id}: ${message(error)}`);
      return;
    }

    await Promise.all(
      recipients.map(async (userId) => {
        try {
          await this.notifications.trigger({
            templateKey: 'reviews_content.qa_answer',
            recipients: [
              {
                userId,
                ...(facts.country === null ? {} : { country: facts.country }),
              },
            ],
            variables: {
              businessName: facts.name,
              businessSlug: facts.slug,
              questionId: question.id,
              questionExcerpt: excerpt(question.body ?? ''),
              answerExcerpt: excerpt(body),
              // Handlebars' built-in `if`: `'yes'` or `''`.
              isAsker: userId === question.authorId ? 'yes' : '',
            },
            idempotencyKey: `qa-answer:${question.id}:${actor.id}:${userId}`,
          });
        } catch (error) {
          this.logger.warn(`Could not announce a Q&A answer to ${userId}: ${message(error)}`);
        }
      }),
    );
  }
}

/** A single line of a post, for a push notification that has one line to spend. */
function excerpt(text: string, max = 140): string {
  const flat = text.replaceAll(/\s+/gu, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
