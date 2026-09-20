/* oxlint-disable no-await-in-loop -- the sweep settles one post at a time on
 * purpose: every `settle` takes that post's row lock, and running two hundred
 * of them at once would hold two hundred connections against a pool of twenty
 * (the P60 lesson). The batch is bounded and the next run takes the rest. */
/**
 * Business posts (P82 · `PAGE-1`; feature map §25 row 2; ADR-090 §2).
 *
 * The rules are in `@jeiger/contracts` — the transition table, the schedule's
 * violations, whether publication is allowed, how a job is keyed. This service
 * locks, re-reads, asks those functions, writes, and announces after commit.
 *
 * ## `settle` is one method and two job names
 *
 * A publish and an expiry can fall due at the same instant — a post scheduled
 * for noon and expiring at noon is legal, and a lost publish job means the
 * sweep does both at once. So both jobs and the sweep call {@link settle},
 * which applies publish *then* expiry under one lock; the outcome never depends
 * on which BullMQ job ran first (the P47 rule).
 *
 * ## Nothing that needs a connection runs under the lock
 *
 * The domain event, the notification trigger and the promotion's first page are
 * all registered with `afterCommit` (P60): composing a notification inside a
 * `FOR UPDATE` transaction reads through a *second* pooled connection, and a
 * burst of publishes against a twenty-connection pool waits on itself. A
 * rolled-back publish therefore announces nothing, which is also the point.
 *
 * ## A refusal is raised outside the transaction that recorded it
 *
 * When a write settles a lapsed schedule and *then* refuses, the refusal is
 * returned from the transaction and thrown after it commits — a throw would
 * roll the settlement back with it (P58, P67).
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import {
  initialReviewStatus,
  nextPostStatus,
  postJobKey,
  postPublishable,
  postScheduleViolations,
  publishDueAt,
  PUBLIC_BUSINESS_POST_STATUSES,
  type BusinessPostReviewStatus,
  type BusinessPostKind,
  type BusinessPostStatus,
  type ConfigContext,
  type CustomCta,
  type FieldError,
  type FlagContext,
} from '@jeiger/contracts';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';
import { jobIdFor } from '../../../infra/queue/job-options.js';
import { QueueService } from '../../../infra/queue/queue.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { BusinessService } from '../listing/business.service.js';
import { BusinessPostRow } from './business-post.entity.js';
import {
  BUSINESS_POST_QUEUE,
  POST_EXPIRE_JOB,
  POST_PROMOTE_JOB,
  POST_PUBLISH_JOB,
  promoteKey,
  type PostExpireJob,
  type PostPromoteJob,
  type PostPublishJob,
} from './business-post.jobs.js';
import { BusinessPostStore } from './business-post.store.js';

/** What a write proposes. Every field is the author's; none is derived. */
export interface PostWrite {
  readonly kind: BusinessPostKind;
  readonly title: string;
  readonly body: string | null;
  readonly mediaIds: readonly string[];
  readonly cta: CustomCta | null;
  readonly productId: string | null;
  readonly publishAt: Date | null;
  readonly expiresAt: Date | null;
  readonly promoteFollowers: boolean;
}

/** A refusal carrying the fields that caused it, for the form to render in place. */
export class PostRejectedError extends BadRequestException {
  constructor(readonly fieldErrors: readonly FieldError[]) {
    super({ message: 'That post cannot be saved as written.', fieldErrors });
  }
}

/** What `settle` did, for the processor's log line. */
export type SettleOutcome = 'published' | 'expired' | 'published_and_expired' | 'nothing';

@Injectable()
export class BusinessPostService {
  private readonly logger = new Logger(BusinessPostService.name);

  constructor(
    private readonly store: BusinessPostStore,
    private readonly businesses: BusinessService,
    private readonly config: ConfigStore,
    private readonly dataSource: DataSource,
    private readonly events: EventBusPublisher,
    private readonly flags: FlagsService,
    // `api-core` schedules and `api-worker` drains; the indexer has neither and
    // never writes a post, so both are optional there (the P64 rule).
    @Optional() @Inject(QueueService) private readonly queues: QueueService | null,
  ) {}

  /* ------------------------------------------------------------------- flag */

  /**
   * `can()` step 1, asked directly — the whole of §25 row 2's gate besides
   * `permission.marketing.manage`.
   *
   * The routes carry no `@Requires()`, because §29's matrix sells no posts
   * tier and inventing a key so the flag had something to gate would be the
   * matrix growing a row nobody wrote (PRD §12 q545). That leaves the flag with
   * nobody to ask it — which is exactly what TASK-082b found: `business_posts`
   * was catalogued, documented here and in ADR-090 §4 as half the gate, and
   * **read by no code at all**, so a capability CLAUDE.md requires to ship
   * behind a flag defaulting off was on for anyone holding the permission.
   * `AdServerService.flagOn` is the precedent for asking it here instead.
   *
   * A failure resolves the flag **off**, the rule every flag answer follows.
   */
  async flagOn(context: FlagContext): Promise<boolean> {
    try {
      return await this.flags.isOn('business_posts', context);
    } catch (error) {
      this.logger.warn(`business_posts could not be resolved: ${String(error)}`);
      return false;
    }
  }

  /** The refusal a write gets when the flag is off, in the `can()` denial shape. */
  assertFlagOn(on: boolean): void {
    if (on) return;
    throw new ForbiddenException({
      message: 'You do not have access to this capability.',
      reason: 'flag',
    });
  }

  /* ------------------------------------------------------------------ write */

  /**
   * Create a post, and publish it now when the author asked for that.
   *
   * The cap is counted under the *listing's* advisory lock rather than on the
   * post row, because "how many live posts does this business have" is a sum
   * across rows and a row lock on one post cannot protect a sum (the P44 rule).
   */
  async create(businessId: string, write: PostWrite, actorId: string): Promise<BusinessPostRow> {
    const context = await this.contextFor(businessId);
    await this.assertWritable(write, context);

    const reviewMode = await this.config.get('business.post_review_mode', context);
    const maxLive = await this.config.get('business.posts_max_live', context);
    const now = new Date();
    const due = publishDueAt({ publishAt: write.publishAt, expiresAt: write.expiresAt }, now);
    // "Publish now" is a `publishAt` already reached, or none at all when the
    // author asked to go live; a draft is a post with no schedule the author
    // did not ask to publish. The route decides which by supplying `publishAt`.
    const wantsLive = write.publishAt !== null;

    let published = false;
    const row = await this.dataSource.transaction(async (manager) => {
      await this.lockListing(businessId, manager);
      if ((await this.store.countLive(businessId, manager)) >= maxLive) {
        throw new ConflictException({
          message: `This listing already holds ${String(maxLive)} live or scheduled posts.`,
          code: 'posts_max_live',
        });
      }

      const reviewStatus = initialReviewStatus(reviewMode);
      const status: BusinessPostStatus = wantsLive
        ? due === null && reviewStatus === 'approved'
          ? 'published'
          : 'scheduled'
        : 'draft';
      published = status === 'published';

      return this.store.insert(
        {
          businessId,
          kind: write.kind,
          status,
          reviewStatus,
          title: write.title,
          body: write.body,
          mediaIds: [...write.mediaIds],
          cta: write.cta,
          productId: write.productId,
          publishAt: write.publishAt,
          expiresAt: write.expiresAt,
          publishedAt: published ? now : null,
          promoteFollowers: write.promoteFollowers,
          createdBy: actorId,
        },
        manager,
      );
    });

    // After commit, never under the lock.
    if (published) await this.announcePublished(row);
    await this.scheduleJobs(row);
    return row;
  }

  /**
   * Edit a post, or move its schedule.
   *
   * A published post can be edited — a typo in a live promotion is exactly the
   * thing an author needs to fix — and editing it does **not** republish or
   * re-announce. Moving the schedule of a scheduled post enqueues a new job
   * whose key carries the new instant; the old job is removed as hygiene and,
   * if the removal fails, finds a row that no longer claims its instant.
   */
  async update(postId: string, write: PostWrite, actorId: string): Promise<BusinessPostRow> {
    const existing = await this.require(postId);
    const context = await this.contextFor(existing.businessId);
    await this.assertWritable(write, context);

    const reviewMode = await this.config.get('business.post_review_mode', context);
    const previousPublishAt = existing.publishAt;
    const previousExpiresAt = existing.expiresAt;

    const updated = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lock(postId, manager);
      if (locked === null) throw new NotFoundException('No such post.');
      if (locked.status === 'removed') {
        throw new ConflictException({ message: 'That post was removed.', code: 'post_removed' });
      }

      /*
       * Re-review on an edit, but only where an administrator is the gate.
       * With `auto` the submission was approved on arrival and an edit changes
       * nothing; with `manual`, editing approved copy and leaving it approved
       * would make the review a formality (ADR-090 §2, PRD §12 q547).
       */
      const reviewStatus =
        reviewMode === 'manual' && locked.status !== 'published'
          ? 'pending'
          : locked.reviewStatus;

      /*
       * A draft or an expired post given an instant in the future becomes
       * `scheduled` — the transition table's `expired → schedule`, which is how
       * a seasonal post is re-run next year without losing its stats or its
       * case history. `publishedAt` is cleared with it: the row is waiting to
       * be published again, and the old instant would be a lie (and a CHECK
       * violation).
       */
      const rescheduling =
        (locked.status === 'draft' || locked.status === 'expired') &&
        publishDueAt({ publishAt: write.publishAt, expiresAt: write.expiresAt }, new Date()) !== null;

      await this.store.update(
        postId,
        {
          kind: write.kind,
          title: write.title,
          body: write.body,
          mediaIds: [...write.mediaIds],
          cta: write.cta,
          productId: write.productId,
          publishAt: write.publishAt,
          expiresAt: write.expiresAt,
          promoteFollowers: write.promoteFollowers,
          reviewStatus,
          ...(rescheduling ? { status: 'scheduled' as const, publishedAt: null } : {}),
        },
        manager,
      );
      void actorId;
      return this.store.find(postId, manager);
    });

    if (updated === null) throw new NotFoundException('No such post.');
    await this.cancelJobs(postId, previousPublishAt, previousExpiresAt);
    await this.scheduleJobs(updated);

    /*
     * An instant already past publishes **now**, on an edit as well as on a
     * create (P82b).
     *
     * `PostWriteDto.publishAt` says "An instant already past publishes now" and
     * it is the body of both routes, but only `create` honoured it: moving a
     * scheduled post's instant into the past left the row `scheduled` with an
     * instant gone by, `publishDueAt` answered `null` so **no job was
     * enqueued**, and nothing published it until the next
     * `business.post_sweep_cron` pass — up to ten minutes of a business
     * pressing Save and watching its own page not change.
     *
     * `settle` is what the delayed job and the sweep call, so this is the same
     * path arriving early rather than a second one (the P47 rule): it takes the
     * row lock, re-reads, applies publish then expiry, and its conditional
     * claim is what stops a job that fires at the same moment announcing twice.
     */
    const stillDue = publishDueAt(
      { publishAt: updated.publishAt, expiresAt: updated.expiresAt },
      new Date(),
    );
    if (updated.status === 'scheduled' && updated.publishAt !== null && stillDue === null) {
      await this.settle(postId, { publishAt: updated.publishAt }, new Date());
      return (await this.store.find(postId)) ?? updated;
    }
    return updated;
  }

  /** Publish now, from the dashboard's button. */
  async publishNow(postId: string): Promise<BusinessPostRow> {
    const row = await this.require(postId);
    const verdict = postPublishable(row.status, row.reviewStatus);
    if (!verdict.ok) throw this.refusal(verdict.reason);

    const now = new Date();
    const published = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lock(postId, manager);
      if (locked === null) return null;
      const again = postPublishable(locked.status, locked.reviewStatus);
      if (!again.ok) return null;

      /*
       * Claim through the same conditional update the job uses, so a button
       * pressed twice and a job arriving at once cannot both announce — which
       * means first moving the row to `scheduled`, the only status that update
       * claims from.
       *
       * **`publishedAt` is cleared on the way through.** Re-running a seasonal
       * post (`expired → publish`) is a *new* publication, so the old instant
       * would be a lie; and `business_posts_published_at_check` refuses a
       * `scheduled` row that still carries one, which is how this was found.
       */
      await this.store.update(
        postId,
        { status: 'scheduled', publishAt: locked.publishAt, publishedAt: null },
        manager,
      );
      const took = await this.store.claimForPublish(postId, locked.publishAt, now, manager);
      return took ? this.store.find(postId, manager) : null;
    });

    if (published === null) {
      throw new ConflictException({ message: 'That post is already live.', code: 'post_status' });
    }
    await this.announcePublished(published);
    await this.scheduleJobs(published);
    return published;
  }

  /**
   * Take a post down — by its author, or by Trust & Safety.
   *
   * The tombstone: the row survives so a case and an audit trail still point at
   * something, and the body is cleared. Idempotent, because the enforcement
   * listener may see the same `trust.action` twice.
   */
  async remove(postId: string, reason: string | null, actorId: string | null): Promise<boolean> {
    const removed = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lock(postId, manager);
      if (locked === null) return false;
      if (nextPostStatus(locked.status, 'remove') === undefined) return false;

      await this.store.update(
        postId,
        {
          status: 'removed',
          body: null,
          mediaIds: [],
          removalReason: reason,
          removedBy: actorId,
          removedAt: new Date(),
        },
        manager,
      );
      return true;
    });

    if (removed) await this.cancelJobsFor(postId);
    return removed;
  }

  /* --------------------------------------------------------------- settling */

  /**
   * Apply everything this post is due for, under one lock.
   *
   * Publish first, then expiry, so a post whose two instants coincide ends in
   * the same state whichever job arrived — and so the sweep, which may be the
   * only caller if a job was lost, does exactly what the jobs would have done.
   *
   * `publishAt`/`expiresAt` are the instants the *caller* decided about. The
   * sweep passes the row's own; a job passes the one it carries, and a row that
   * no longer claims it is a row whose schedule moved.
   */
  async settle(
    postId: string,
    due: { publishAt?: Date | null; expiresAt?: Date | null },
    now: Date,
  ): Promise<SettleOutcome> {
    let publishedRow: BusinessPostRow | null = null;

    const outcome = await this.dataSource.transaction(async (manager): Promise<SettleOutcome> => {
      const locked = await this.store.lock(postId, manager);
      if (locked === null) return 'nothing';

      let didPublish = false;
      if (due.publishAt !== undefined) {
        const verdict = postPublishable(locked.status, locked.reviewStatus);
        if (!verdict.ok) {
          if (verdict.reason === 'review' && locked.status === 'scheduled') {
            // The one case that must not be silent: its instant arrived and a
            // moderator has not decided, so it stays scheduled and somebody has
            // to notice (PRD §12 q547).
            this.logger.warn(
              `post ${postId} was due at ${locked.publishAt?.toISOString() ?? 'now'} but its ` +
                `review is ${locked.reviewStatus}; it stays scheduled until an administrator decides`,
            );
          }
        } else if (
          locked.publishAt !== null &&
          due.publishAt !== null &&
          locked.publishAt.getTime() !== due.publishAt.getTime()
        ) {
          this.logger.debug(`post ${postId} moved its instant; this job is stale`);
        } else {
          didPublish = await this.store.claimForPublish(postId, locked.publishAt, now, manager);
        }
      }

      let didExpire = false;
      const expiresAt = due.expiresAt ?? locked.expiresAt;
      if (due.expiresAt !== undefined && expiresAt !== null && expiresAt.getTime() <= now.getTime()) {
        didExpire = await this.store.claimForExpiry(postId, expiresAt, manager);
      }

      if (didPublish) publishedRow = await this.store.find(postId, manager);

      if (didPublish && didExpire) return 'published_and_expired';
      if (didPublish) return 'published';
      if (didExpire) return 'expired';
      return 'nothing';
    });

    // A post that went live and immediately expired was never visible; telling
    // its followers about it would be an announcement for a page that is gone.
    if (publishedRow !== null && outcome === 'published') {
      await this.announcePublished(publishedRow);
      await this.scheduleExpiry(publishedRow);
    }
    return outcome;
  }

  /** The sweep: everything due, in one batch. Bookkeeping, never the correctness path. */
  async sweep(now: Date, limit: number): Promise<{ published: number; expired: number }> {
    const [toPublish, toExpire] = await Promise.all([
      this.store.duePublish(now, limit),
      this.store.dueExpiry(now, limit),
    ]);

    let published = 0;
    let expired = 0;
    for (const row of toPublish) {
      const outcome = await this.settle(row.id, { publishAt: row.publishAt }, now);
      if (outcome === 'published' || outcome === 'published_and_expired') published += 1;
    }
    for (const row of toExpire) {
      const outcome = await this.settle(row.id, { expiresAt: row.expiresAt }, now);
      if (outcome === 'expired' || outcome === 'published_and_expired') expired += 1;
    }
    return { published, expired };
  }

  /* ------------------------------------------------------------------ reads */

  async require(postId: string): Promise<BusinessPostRow> {
    const row = await this.store.find(postId);
    if (row === null) throw new NotFoundException('No such post.');
    return row;
  }

  /** What the dashboard reads: this listing's posts in the states it asked for. */
  listForOwner(
    businessId: string,
    statuses: readonly BusinessPostStatus[],
    page: { limit: number; offset: number },
  ): Promise<{ items: BusinessPostRow[]; total: number }> {
    return this.store.listForBusiness(businessId, statuses, page);
  }

  /** What a stranger reads: published only, newest first. */
  listPublic(
    businessId: string,
    page: { limit: number; offset: number },
  ): Promise<{ items: BusinessPostRow[]; total: number }> {
    return this.store.listForBusiness(businessId, PUBLIC_BUSINESS_POST_STATUSES, page);
  }

  /**
   * A post under another listing's id is the same 404 as one that never
   * existed.
   *
   * The routes are `/businesses/:businessId/posts/:postId` and the permission
   * is scoped to `:businessId`, so without this a team member of listing A
   * holding `permission.marketing.manage` there could edit listing B's post by
   * naming their own id in the path — the whole point of scoping the
   * permission, undone by not checking the child belongs to the parent.
   */
  async assertBelongsTo(postId: string, businessId: string): Promise<BusinessPostRow> {
    const row = await this.require(postId);
    if (row.businessId !== businessId) throw new NotFoundException('No such post.');
    return row;
  }

  /* ------------------------------------------------------------ moderation */

  /**
   * An administrator's decision on a post (`business.post_review_mode` is
   * `manual`).
   *
   * **Approving a post whose instant has already passed publishes it**, on the
   * next sweep rather than here: its delayed job ran while the review was
   * `pending`, found `postPublishable` refusing with `review`, logged it and
   * left the row scheduled. The sweep looks for exactly that state, so the post
   * goes live within `business.post_sweep_cron` of the approval instead of
   * waiting for an instant that will never come round again (PRD §12 q547).
   */
  async review(
    postId: string,
    decision: 'approved' | 'rejected',
    note: string | null,
    actorId: string,
  ): Promise<BusinessPostRow> {
    const reviewed = await this.dataSource.transaction(async (manager) => {
      const locked = await this.store.lock(postId, manager);
      if (locked === null) throw new NotFoundException('No such post.');
      if (locked.status === 'removed') {
        throw new ConflictException({ message: 'That post was removed.', code: 'post_removed' });
      }

      await this.store.update(
        postId,
        {
          reviewStatus: decision,
          reviewNote: note,
          reviewedBy: actorId,
          reviewedAt: new Date(),
        },
        manager,
      );
      return this.store.find(postId, manager);
    });

    if (reviewed === null) throw new NotFoundException('No such post.');
    // An approved post whose instant is still ahead gets its job now: it had
    // none while the review was pending, because a job that could not publish
    // would have been a job that always no-ops.
    if (decision === 'approved') await this.scheduleJobs(reviewed);
    return reviewed;
  }

  /** The Super Admin's queue. */
  listForReview(
    reviewStatus: BusinessPostReviewStatus,
    page: { limit: number; offset: number },
  ): Promise<{ items: BusinessPostRow[]; total: number }> {
    return this.store.listForReview(reviewStatus, page);
  }

  /* -------------------------------------------------------------- scheduling */

  /** Enqueue whatever this row is now waiting for. Never fails the write. */
  private async scheduleJobs(row: BusinessPostRow): Promise<void> {
    const due = publishDueAt({ publishAt: row.publishAt, expiresAt: row.expiresAt }, new Date());
    if (row.status === 'scheduled' && due !== null) {
      await this.enqueueAt<PostPublishJob>(
        POST_PUBLISH_JOB,
        { postId: row.id, publishAt: due.toISOString() },
        postJobKey(row.id, 'publish', due),
        due,
      );
    }
    await this.scheduleExpiry(row);
  }

  private async scheduleExpiry(row: BusinessPostRow): Promise<void> {
    if (row.expiresAt === null) return;
    if (row.status !== 'published' && row.status !== 'scheduled') return;
    await this.enqueueAt<PostExpireJob>(
      POST_EXPIRE_JOB,
      { postId: row.id, expiresAt: row.expiresAt.toISOString() },
      postJobKey(row.id, 'expire', row.expiresAt),
      row.expiresAt,
    );
  }

  private async enqueueAt<TJob>(
    name: string,
    data: TJob,
    idempotencyKey: string,
    at: Date,
  ): Promise<void> {
    if (this.queues === null) return;
    try {
      await this.queues.add(BUSINESS_POST_QUEUE, name, data, {
        idempotencyKey,
        delay: Math.max(0, at.getTime() - Date.now()),
      });
    } catch (error) {
      // The sweep is why this is survivable: a lost job is a post the sweep
      // picks up within `business.post_sweep_cron`.
      this.logger.error(
        `could not enqueue ${name} for post ${idempotencyKey}; the sweep will catch it: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /**
   * Remove the jobs a moved or removed post no longer needs.
   *
   * Hygiene, not the guarantee: a removal that misses (a Redis blink, a job
   * already active) leaves a job that locks the row, finds an instant it does
   * not claim, and does nothing.
   */
  private async cancelJobs(
    postId: string,
    publishAt: Date | null,
    expiresAt: Date | null,
  ): Promise<void> {
    if (this.queues === null) return;
    const keys = [
      publishAt === null ? null : postJobKey(postId, 'publish', publishAt),
      expiresAt === null ? null : postJobKey(postId, 'expire', expiresAt),
    ].filter((key): key is string => key !== null);
    await this.removeKeys(keys);
  }

  private async cancelJobsFor(postId: string): Promise<void> {
    const row = await this.store.find(postId);
    if (row === null) return;
    await this.cancelJobs(postId, row.publishAt, row.expiresAt);
  }

  private async removeKeys(keys: readonly string[]): Promise<void> {
    if (this.queues === null || keys.length === 0) return;
    const queue = this.queues.queueFor(BUSINESS_POST_QUEUE);
    await Promise.allSettled(keys.map(async (key) => queue.remove(jobIdFor(key))));
  }

  /* -------------------------------------------------------------- announcing */

  /**
   * Tell the platform a post went live.
   *
   * The domain event first (its consumers decide for themselves), then the
   * promotion's first page if the author asked for one. Best-effort: the post
   * is live, and a lost announcement is a page that still shows it.
   */
  private async announcePublished(row: BusinessPostRow): Promise<void> {
    try {
      await this.events.publish({
        name: 'business.post_published',
        subject: { type: 'business_post', id: row.id },
        // A post whose author was erased (`AUTH-6` detaches `created_by`) is
        // still the platform's own announcement, so the actor is `system`
        // rather than an absent field the envelope refuses.
        actor:
          row.createdBy === null
            ? { type: 'system' }
            : { type: 'user', id: row.createdBy },
        payload: {
          businessId: row.businessId,
          kind: row.kind,
          promoteFollowers: row.promoteFollowers,
        },
      });
    } catch (error) {
      this.logger.warn(
        `could not announce business.post_published for ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }

    if (!row.promoteFollowers || this.queues === null) return;
    try {
      await this.queues.add<PostPromoteJob>(
        BUSINESS_POST_QUEUE,
        POST_PROMOTE_JOB,
        { postId: row.id, cursor: null, page: 0, sent: 0 },
        { idempotencyKey: promoteKey(row.id, 0) },
      );
    } catch (error) {
      this.logger.warn(
        `could not enqueue the promotion for post ${row.id}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /* ----------------------------------------------------------------- helpers */

  private refusal(reason: 'status' | 'review'): ConflictException {
    return reason === 'review'
      ? new ConflictException({
          message: 'That post is waiting for an administrator to review it.',
          code: 'post_in_review',
        })
      : new ConflictException({
          message: 'That post cannot be published from where it is.',
          code: 'post_status',
        });
  }

  private async assertWritable(write: PostWrite, context: ConfigContext): Promise<void> {
    const [maxScheduleDays, maxLiveDays] = await Promise.all([
      this.config.get('business.post_max_schedule_days', context),
      this.config.get('business.post_max_live_days', context),
    ]);

    const errors = postScheduleViolations(
      { publishAt: write.publishAt, expiresAt: write.expiresAt },
      { now: new Date(), maxScheduleDays, maxLiveDays },
    );
    if (errors.length > 0) throw new PostRejectedError(errors);
  }

  private async contextFor(businessId: string): Promise<ConfigContext> {
    const row = await this.businesses.getByIdOrSlug(businessId).catch(() => undefined);
    return row === undefined ? {} : this.businesses.configContext(row.locationId);
  }

  /**
   * The listing's advisory lock — what makes `posts_max_live` a real ceiling.
   *
   * A sum across rows cannot be protected by a row lock on one of them (P44),
   * so every write that could add to the count takes this first.
   */
  private async lockListing(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      `business-posts:${businessId}`,
    ]);
  }
}
