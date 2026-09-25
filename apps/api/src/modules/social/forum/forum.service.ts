/**
 * The Talk forum — threads and replies on a city's board, filed under a
 * category (P88b · TASK-088b; `SOC-4`; feature map §19 "Talk forum
 * (categories/cities, threads, replies, report)"; ADR-113).
 *
 * ## Who may do what
 *
 * | action | who |
 * |---|---|
 * | read a board, a thread, its replies | anybody, signed out included — except posts by somebody the viewer blocked or who blocked them, which are a 404 |
 * | start a thread, reply | any account, while `talk_forum` is on for them and the thread's city, within `forum.limits` |
 * | reply to a **locked** thread | nobody — a lock is a moderator's decision and the forum has no organizer to exempt |
 * | edit, withdraw | the author, on their own published post — flag on or off |
 * | report | anybody who may read it, except its author — flag on or off |
 * | remove, lock | the Super Admin console (`permission.content.moderate`) and `trust.action` |
 *
 * **The flag stops new posts and nothing else.** `talk_forum` is catalogued
 * with `gates: []` (P08), so no route's `@Requires()` could ask it and the
 * service must (P82b). It is asked at the two acts that *begin* something —
 * a thread, a reply — and never at reading, editing or withdrawing what
 * somebody already wrote, nor at reporting: a switch turned off must stop the
 * forum growing without stranding people's words or silencing a complaint
 * (P86a; `report.service.ts`: "reporting is never gated").
 *
 * ## One vocabulary
 *
 * A thread's city is a `locations` row of kind `city` that JEIGER supports,
 * and its category is an active `categories` row — asked of `modules/geo` and
 * `modules/taxonomy` through their exported services, never read from their
 * tables. The flag and the config rows are resolved for **the thread's city**,
 * so a region-scoped limit or a country-targeted rollout follows the board
 * rather than wherever the writer happens to be.
 *
 * ## Tombstones and counts
 *
 * Withdrawing a thread that has replies leaves a bodiless tombstone so the
 * replies keep their place; one nobody answered is removed outright. A reply
 * has nothing hanging off it (q698), so withdrawing one removes it. A
 * moderator's removal is always a tombstone with its reason. `reply_count` is
 * recomputed in every write's transaction, under the thread's row lock.
 *
 * ## Reports
 *
 * Filed with Trust & Safety through `TRUST_REPORTS` as `talk_post`, the name
 * feature map §31 already gave a Talk post, and **nowhere else**: the forum
 * has no organizer, so there is no second reader to keep a queue for (Q&A's
 * arrangement, P83a). A decision comes back as `trust.action`
 * `remove_content`, applied by `ForumEnforcementListener`.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  forumCategoryScope,
  forumThreadOpen,
  visibleBody,
  type AdminForumTaxonomy,
  type ConfigContext,
  type ForumLimits,
  type ForumPlace,
  type ForumReply,
  type ForumReplyPage,
  type ForumRules,
  type ForumSort,
  type ForumThread,
  type ForumThreadPage,
} from '@jeiger/contracts';

import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import type { Principal } from '../../identity/identity.types.js';
import {
  PROFILE_NAMES,
  type ProfileNameLookup,
} from '../../profile/directory/profile-names.port.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import {
  TRUST_REPORTS,
  TrustReportRefusedError,
  type TrustReportsPort,
} from '../../trust/reports/trust-reports.port.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../blocks/social-graph.port.js';
import type { ForumReplyRow, ForumThreadRow } from '../entities/forum.entity.js';
import {
  ForumRejectedError,
  forumNotFound,
  forumOff,
  forumQuota,
  invalidForumPost,
  type ForumFieldError,
} from './forum-errors.js';
import { ForumStore, type ForumPostKind } from './forum.store.js';

/** Engineering ceilings, not product rules. */
export const FORUM_PAGE_MAX = 100;
const DAY_MS = 86_400_000;

/** A city, as a thread uses it: its label and the country its rules come from. */
interface CityFacts {
  readonly place: ForumPlace;
  readonly country: string | null;
  readonly kind: string;
  readonly supported: boolean;
}

interface ThreadSeat {
  readonly thread: ForumThreadRow;
  readonly country: string | null;
  readonly context: ConfigContext;
}

@Injectable()
export class ForumService {
  private readonly logger = new Logger(ForumService.name);

  constructor(
    private readonly store: ForumStore,
    private readonly config: ConfigStore,
    private readonly flags: FlagsService,
    private readonly locations: LocationService,
    private readonly categories: CategoryService,
    @Inject(PROFILE_NAMES) private readonly names: ProfileNameLookup,
    @Inject(SOCIAL_GRAPH) private readonly graph: SocialGraph,
    /*
     * Optional for the reason `QaService`'s is: a report is filed with Trust &
     * Safety, and a composition root without `TrustModule` should refuse to
     * file rather than refuse to start.
     */
    @Optional() @Inject(TRUST_REPORTS) private readonly reports: TrustReportsPort | null = null,
  ) {}

  /* ------------------------------------------------------------------ reads */

  /**
   * What a composer may not set. With a `cityId`, the flag and the limits are
   * that city's; without one, the platform's — a country-targeted rollout
   * then reads as closed, which is why a surface passes the board it is on.
   */
  async rules(viewer: Principal | null, cityId?: string): Promise<ForumRules> {
    let country: string | null = null;
    if (cityId !== undefined) {
      const city = await this.cityFacts(cityId);
      if (city === null) throw new ForumRejectedError('not_found', 'There is no such city.');
      country = city.country;
    }
    const [open, limits] = await Promise.all([
      this.isOpen(viewer, country),
      this.limitsFor(contextOf(country)),
    ]);
    return {
      open,
      canPost: open && viewer !== null,
      titleMax: limits.titleMax,
      bodyMax: limits.bodyMax,
      replyMax: limits.replyMax,
    };
  }

  async board(
    viewer: Principal | null,
    query: {
      readonly cityId?: string | undefined;
      readonly categoryId?: string | undefined;
      readonly sort?: ForumSort | undefined;
      readonly limit?: number | undefined;
      readonly offset?: number | undefined;
    },
  ): Promise<ForumThreadPage> {
    const sort = query.sort ?? (await this.config.get('forum.default_sort', {}));
    const categoryIds =
      query.categoryId === undefined ? undefined : await this.categoryScope(query.categoryId);
    const result = await this.store.board({
      cityId: query.cityId,
      categoryIds,
      sort,
      limit: Math.min(query.limit ?? 20, FORUM_PAGE_MAX),
      offset: query.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return { items: await this.presentThreads(viewer, result.rows), total: result.total, sort };
  }

  async get(viewer: Principal | null, threadId: string): Promise<ForumThread> {
    const thread = await this.visibleThread(viewer, threadId);
    return this.presentThread(viewer, thread);
  }

  async replies(
    viewer: Principal | null,
    threadId: string,
    page: { readonly limit?: number | undefined; readonly offset?: number | undefined },
  ): Promise<ForumReplyPage> {
    const thread = await this.visibleThread(viewer, threadId);
    const result = await this.store.replies(thread.id, {
      limit: Math.min(page.limit ?? 50, FORUM_PAGE_MAX),
      offset: page.offset ?? 0,
      hiddenAuthors: await this.hiddenAuthorsFor(viewer),
    });
    return { items: await this.presentReplies(viewer, result.rows), total: result.total };
  }

  /* ----------------------------------------------------------------- writes */

  async create(
    principal: Principal,
    input: {
      readonly cityId: string;
      readonly categoryId: string;
      readonly title: string;
      readonly body: string;
    },
  ): Promise<ForumThread> {
    const city = await this.cityFacts(input.cityId);
    // The city first: without it there is no country to ask the flag for.
    const cityError = cityFieldError(city);
    if (cityError !== null) throw invalidForumPost([cityError]);
    const country = city?.country ?? null;

    if (!(await this.isOpen(principal, country))) throw forumOff();

    const context = contextOf(country);
    const limits = await this.limitsFor(context);
    const errors: ForumFieldError[] = [];
    const categoryError = await this.categoryFieldError(input.categoryId);
    if (categoryError !== null) errors.push(categoryError);
    const title = bounded(input.title, 'title', limits.titleMax, errors);
    const body = bounded(input.body, 'body', limits.bodyMax, errors);
    if (errors.length > 0) throw invalidForumPost(errors);

    await this.assertAllowance('thread', principal.id, limits.threadsPerDay);

    const created = await this.store.transaction(async (manager) =>
      this.store.insertThread(
        {
          locationId: input.cityId,
          categoryId: input.categoryId,
          authorId: principal.id,
          title,
          body,
        },
        manager,
      ),
    );
    return this.presentThread(principal, created);
  }

  /** Rewording your own thread. The flag is not asked: this is not a new post. */
  async update(
    principal: Principal,
    threadId: string,
    input: { readonly title?: string | undefined; readonly body?: string | undefined },
  ): Promise<ForumThread> {
    const seat = await this.threadSeat(await this.ownThread(principal, threadId));
    const limits = await this.limitsFor(seat.context);
    const errors: ForumFieldError[] = [];
    const title =
      input.title === undefined
        ? undefined
        : bounded(input.title, 'title', limits.titleMax, errors);
    const body =
      input.body === undefined ? undefined : bounded(input.body, 'body', limits.bodyMax, errors);
    if (errors.length > 0) throw invalidForumPost(errors);

    await this.store.transaction(async (manager) => {
      const locked = await this.store.lockThread(seat.thread.id, manager);
      if (locked?.status !== 'published') throw gone('thread');
      await this.store.updateThread(
        seat.thread.id,
        {
          ...(title === undefined ? {} : { title }),
          ...(body === undefined ? {} : { body }),
          editedAt: new Date(),
        },
        manager,
      );
    });
    return this.get(principal, seat.thread.id);
  }

  /**
   * Withdrawing your own thread: a tombstone while replies hang off it, gone
   * outright when nobody answered. Idempotent — withdrawing a withdrawn thread
   * does nothing.
   */
  async delete(principal: Principal, threadId: string): Promise<void> {
    const thread = await this.store.findThread(threadId);
    if (thread === undefined) throw forumNotFound();
    if (thread.authorId !== principal.id) throw notAuthor('thread');

    await this.store.transaction(async (manager) => {
      const locked = await this.store.lockThread(thread.id, manager);
      if (locked?.status !== 'published') return;
      if (await this.store.hasReplies(thread.id, manager)) {
        await this.store.updateThread(
          thread.id,
          { status: 'deleted', title: null, body: null },
          manager,
        );
      } else {
        await this.store.deleteThread(thread.id, manager);
      }
    });
  }

  async reply(principal: Principal, threadId: string, rawBody: string): Promise<ForumReply> {
    const seat = await this.threadSeat(await this.visibleThread(principal, threadId));
    if (!(await this.isOpen(principal, seat.country))) throw forumOff();
    assertOpen(seat.thread);

    const limits = await this.limitsFor(seat.context);
    const errors: ForumFieldError[] = [];
    const body = bounded(rawBody, 'body', limits.replyMax, errors);
    if (errors.length > 0) throw invalidForumPost(errors);
    await this.assertAllowance('reply', principal.id, limits.repliesPerDay);

    const created = await this.store.transaction(async (manager) => {
      const locked = await this.store.lockThread(seat.thread.id, manager);
      if (locked === undefined) throw forumNotFound();
      // Re-read under the lock: a lock or a removal may have landed since.
      assertOpen(locked);
      const row = await this.store.insertReply(
        { threadId: locked.id, authorId: principal.id, body },
        manager,
      );
      await this.store.recountThread(locked.id, manager);
      return row;
    });

    const [view] = await this.presentReplies(principal, [created]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw forumNotFound('reply');
    return view;
  }

  async updateReply(principal: Principal, replyId: string, rawBody: string): Promise<ForumReply> {
    const reply = await this.store.findReply(replyId);
    if (reply === undefined) throw forumNotFound('reply');
    if (reply.authorId !== principal.id) throw notAuthor('reply');
    if (reply.status !== 'published') throw gone('reply');

    const thread = await this.store.findThread(reply.threadId);
    /* c8 ignore next -- a reply cascades with its thread. */
    if (thread === undefined) throw forumNotFound('reply');
    const limits = await this.limitsFor((await this.threadSeat(thread)).context);
    const errors: ForumFieldError[] = [];
    const body = bounded(rawBody, 'body', limits.replyMax, errors);
    if (errors.length > 0) throw invalidForumPost(errors);

    const editedAt = new Date();
    await this.store.transaction(async (manager) => {
      await this.store.lockThread(reply.threadId, manager);
      const current = await this.store.findReply(reply.id, manager);
      if (current?.status !== 'published') throw gone('reply');
      await this.store.updateReply(reply.id, { body, editedAt }, manager);
    });
    const [view] = await this.presentReplies(principal, [{ ...reply, body, editedAt }]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw forumNotFound('reply');
    return view;
  }

  /** Withdrawing your own reply removes it: nothing hangs off a reply. Idempotent. */
  async deleteReply(principal: Principal, replyId: string): Promise<void> {
    const reply = await this.store.findReply(replyId);
    if (reply === undefined) return;
    if (reply.authorId !== principal.id) throw notAuthor('reply');
    if (reply.status === 'removed') throw gone('reply');

    await this.store.transaction(async (manager) => {
      await this.store.lockThread(reply.threadId, manager);
      await this.store.deleteReply(reply.id, manager);
      await this.store.recountThread(reply.threadId, manager);
    });
  }

  /* ----------------------------------------------------------------- report */

  /**
   * File a report with Trust & Safety and keep no queue of our own.
   *
   * Never gated by the flag, like `POST /reports` itself. The context is the
   * thread's city, so trust's region-scoped rules apply where the post is.
   */
  async report(
    principal: Principal,
    target: { readonly kind: ForumPostKind; readonly id: string },
    input: { readonly reason: string; readonly note?: string | undefined },
  ): Promise<{ caseId: string }> {
    let thread: ForumThreadRow;
    let authorId: string | null;
    let status: ForumThreadRow['status'];
    if (target.kind === 'thread') {
      thread = await this.visibleThread(principal, target.id);
      authorId = thread.authorId;
      status = thread.status;
    } else {
      const reply = await this.visibleReply(principal, target.id);
      const parent = await this.store.findThread(reply.threadId);
      /* c8 ignore next -- a reply cascades with its thread. */
      if (parent === undefined) throw forumNotFound('reply');
      thread = parent;
      authorId = reply.authorId;
      status = reply.status;
    }
    // A tombstone has no words left to complain about; the case, if any, is open already.
    if (status !== 'published') throw gone(target.kind);
    if (authorId === principal.id) {
      throw new ForumRejectedError('own_post', 'You cannot report what you wrote.');
    }
    if (this.reports === null) {
      this.logger.warn('TRUST_REPORTS is absent from this process; a forum report was refused');
      throw new ForumRejectedError('unavailable', 'Reporting is unavailable right now.');
    }

    const { context } = await this.threadSeat(thread);
    try {
      const filed = await this.reports.file(
        principal.id,
        {
          entityType: 'talk_post',
          entityId: target.id,
          reason: input.reason,
          ...(input.note === undefined ? {} : { note: input.note }),
        },
        context,
      );
      return { caseId: filed.caseId };
    } catch (error) {
      if (error instanceof TrustReportRefusedError) {
        if (error.reason === 'rate_limited') {
          throw new ForumRejectedError('throttled', error.message);
        }
        throw invalidForumPost([
          {
            field: error.reason === 'note_required' ? 'note' : 'reason',
            code: error.reason,
            message: error.message,
          },
        ]);
      }
      throw error;
    }
  }

  /* ------------------------------------------------------------- moderation */

  /**
   * Lock or unlock a thread. `applied: false` when it was already in that
   * state, so a double-click writes one audit row rather than two.
   */
  async setLocked(
    threadId: string,
    moderatorId: string,
    locked: boolean,
    onApplied?: (manager: EntityManager) => Promise<void>,
  ): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const thread = await this.store.lockThread(threadId, manager);
      if (thread === undefined) throw forumNotFound();
      if ((thread.lockedAt !== null) === locked) return false;
      await this.store.updateThread(
        thread.id,
        locked
          ? { lockedAt: new Date(), lockedBy: moderatorId }
          : { lockedAt: null, lockedBy: null },
        manager,
      );
      if (onApplied !== undefined) await onApplied(manager);
      return true;
    });
  }

  /**
   * Take a thread or a reply down — a bodiless tombstone with its reason,
   * counts recomputed under the thread's lock. Idempotent: `false` when it was
   * already removed or no longer exists, and then `onApplied` is not called,
   * so a redelivered `trust.action` writes no second audit receipt.
   */
  async applyRemoval(
    kind: ForumPostKind,
    postId: string,
    removedBy: string | null,
    reason: string,
    onApplied?: (manager: EntityManager) => Promise<void>,
  ): Promise<boolean> {
    return this.store.transaction(async (manager) => {
      const threadId =
        kind === 'thread' ? postId : (await this.store.findReply(postId, manager))?.threadId;
      if (threadId === undefined) return false;
      // The parent first, whichever kind is removed — the order every writer takes.
      if ((await this.store.lockThread(threadId, manager)) === undefined) return false;
      const removed = await this.store.markRemoved(kind, postId, removedBy, reason, manager);
      if (removed === null) return false;
      if (kind === 'reply') await this.store.recountThread(removed.threadId, manager);
      if (onApplied !== undefined) await onApplied(manager);
      return true;
    });
  }

  /** Which table an id is in — a trust decision names a `talk_post` of either kind. */
  async kindOf(postId: string): Promise<ForumPostKind | null> {
    if ((await this.store.findThread(postId)) !== undefined) return 'thread';
    if ((await this.store.findReply(postId)) !== undefined) return 'reply';
    return null;
  }

  /**
   * §19's "taxonomy" read: every category and city a thread is filed under,
   * how many published threads each carries, and its name — `null` when the
   * row no longer resolves, which is the case the console exists to surface.
   */
  async taxonomy(): Promise<AdminForumTaxonomy> {
    const counts = await this.store.taxonomyCounts();
    const [categoryNames, cityNames] = await Promise.all([
      this.categoryLabels(counts.categories.map((entry) => entry.id)),
      this.cityLabels(counts.cities.map((entry) => entry.id)),
    ]);
    return {
      categories: counts.categories.map((entry) => ({
        id: entry.id,
        name: categoryNames.get(entry.id)?.name ?? null,
        threads: entry.threads,
      })),
      cities: counts.cities.map((entry) => ({
        id: entry.id,
        name: cityNames.get(entry.id)?.place.name ?? null,
        threads: entry.threads,
      })),
    };
  }

  /* ---------------------------------------------------------------- helpers */

  private async isOpen(viewer: Principal | null, country: string | null): Promise<boolean> {
    try {
      return await this.flags.isOn('talk_forum', {
        ...(viewer === null ? {} : { userId: viewer.id }),
        ...(country === null ? {} : { country }),
      });
    } catch (error) {
      // `FlagsService` resolves every failure off itself; this is the belt.
      this.logger.warn(`talk_forum could not be evaluated: ${messageOf(error)}`);
      return false;
    }
  }

  private async limitsFor(context: ConfigContext): Promise<ForumLimits> {
    return this.config.get('forum.limits', context);
  }

  /**
   * A soft bound, counted before the write, `qa.limits`' arrangement: two
   * racing posts can both pass, which is acceptable for anti-spam and not
   * worth serialising a public write path over.
   */
  private async assertAllowance(
    kind: ForumPostKind,
    authorId: string,
    perDay: number,
  ): Promise<void> {
    const now = Date.now();
    const { written, oldest } = await this.store.writtenSince(
      kind,
      authorId,
      new Date(now - DAY_MS),
    );
    if (written < perDay) return;
    const resetsAt = new Date((oldest?.getTime() ?? now) + DAY_MS);
    throw forumQuota(kind, perDay, resetsAt);
  }

  private async visibleThread(viewer: Principal | null, threadId: string): Promise<ForumThreadRow> {
    const thread = await this.store.findThread(threadId);
    if (thread === undefined) throw forumNotFound();
    if (await this.isHiddenFrom(viewer, thread.authorId)) throw forumNotFound();
    return thread;
  }

  private async visibleReply(viewer: Principal | null, replyId: string): Promise<ForumReplyRow> {
    const reply = await this.store.findReply(replyId);
    if (reply === undefined) throw forumNotFound('reply');
    if (await this.isHiddenFrom(viewer, reply.authorId)) throw forumNotFound('reply');
    return reply;
  }

  private async ownThread(principal: Principal, threadId: string): Promise<ForumThreadRow> {
    const thread = await this.store.findThread(threadId);
    if (thread === undefined) throw forumNotFound();
    if (thread.authorId !== principal.id) throw notAuthor('thread');
    if (thread.status !== 'published') throw gone('thread');
    return thread;
  }

  /** The thread's country, and the config context its rules resolve in. */
  private async threadSeat(thread: ForumThreadRow): Promise<ThreadSeat> {
    const city = await this.cityFacts(thread.locationId);
    const country = city?.country ?? null;
    return { thread, country, context: contextOf(country) };
  }

  /** `null` when the id names no location. Never throws: a failed lookup is an absent label. */
  private async cityFacts(cityId: string): Promise<CityFacts | null> {
    try {
      const path = await this.locations.ancestors(cityId);
      const self = path.find((node) => node.id === cityId);
      if (self === undefined) return null;
      const country = path.find((node) => node.kind === 'country')?.code ?? null;
      return {
        place: { id: self.id, name: self.name, slug: self.slug },
        country,
        kind: self.kind,
        supported: self.supported,
      };
    } catch {
      return null;
    }
  }

  private async categoryFieldError(categoryId: string): Promise<ForumFieldError | null> {
    try {
      const category = await this.categories.get(categoryId);
      return category.status === 'active'
        ? null
        : { field: 'categoryId', code: 'inactive', message: 'That category is not in use.' };
    } catch {
      return { field: 'categoryId', code: 'not_found', message: 'There is no such category.' };
    }
  }

  /**
   * The category and its descendants. A failure to read the taxonomy narrows
   * the board to the category itself rather than failing the page.
   */
  private async categoryScope(categoryId: string): Promise<string[]> {
    try {
      return forumCategoryScope(await this.categories.list({}), categoryId);
    } catch (error) {
      this.logger.warn(`the category tree could not be read: ${messageOf(error)}`);
      return [categoryId];
    }
  }

  private async hiddenAuthorsFor(viewer: Principal | null): Promise<readonly string[]> {
    if (viewer === null) return [];
    return this.graph.blockedIdsFor(viewer.id);
  }

  private async isHiddenFrom(viewer: Principal | null, authorId: string | null): Promise<boolean> {
    if (viewer === null || authorId === null || authorId === viewer.id) return false;
    return this.graph.isBlockedEitherWay(viewer.id, authorId);
  }

  private async cityLabels(ids: readonly string[]): Promise<Map<string, CityFacts>> {
    const unique = [...new Set(ids)];
    const facts = await Promise.all(unique.map(async (id) => this.cityFacts(id)));
    const labels = new Map<string, CityFacts>();
    for (const [index, id] of unique.entries()) {
      const fact = facts[index];
      if (fact !== null && fact !== undefined) labels.set(id, fact);
    }
    return labels;
  }

  private async categoryLabels(ids: readonly string[]): Promise<Map<string, ForumPlace>> {
    const unique = [...new Set(ids)];
    const labels = new Map<string, ForumPlace>();
    await Promise.all(
      unique.map(async (id) => {
        try {
          const category = await this.categories.get(id);
          labels.set(id, { id: category.id, name: category.name, slug: category.slug });
        } catch {
          // A category that stopped resolving loses its label, not its threads.
        }
      }),
    );
    return labels;
  }

  private async presentThread(viewer: Principal | null, row: ForumThreadRow): Promise<ForumThread> {
    const [view] = await this.presentThreads(viewer, [row]);
    /* c8 ignore next -- one row in, one view out. */
    if (view === undefined) throw forumNotFound();
    return view;
  }

  private async presentThreads(
    viewer: Principal | null,
    rows: readonly ForumThreadRow[],
  ): Promise<ForumThread[]> {
    if (rows.length === 0) return [];
    const [names, cities, categories] = await Promise.all([
      this.names.displayNamesOf(authorsOf(rows)),
      this.cityLabels(rows.map((row) => row.locationId)),
      this.categoryLabels(rows.map((row) => row.categoryId)),
    ]);
    // Whether a reply would be accepted: the flag, per country on the page.
    const countries = [...new Set(rows.map((row) => cities.get(row.locationId)?.country ?? null))];
    const open = new Map<string | null, boolean>(
      await Promise.all(
        countries.map(async (country) => [country, await this.isOpen(viewer, country)] as const),
      ),
    );

    return rows.map((row) => {
      const published = row.status === 'published';
      const mine = viewer !== null && row.authorId === viewer.id;
      const locked = row.lockedAt !== null;
      const city = cities.get(row.locationId);
      return {
        id: row.id,
        city: city?.place ?? null,
        category: categories.get(row.categoryId) ?? null,
        author:
          row.authorId === null || !published
            ? null
            : { id: row.authorId, displayName: names.get(row.authorId) ?? null },
        title: published ? row.title : null,
        body: visibleBody(row.status, row.body),
        status: row.status,
        locked,
        replyCount: row.replyCount,
        canEdit: mine && published,
        canDelete: mine && published,
        canReply:
          viewer !== null &&
          (open.get(city?.country ?? null) ?? false) &&
          forumThreadOpen({ status: row.status, locked }),
        canReport: viewer !== null && !mine && published,
        lastActivityAt: row.lastActivityAt.toISOString(),
        editedAt: row.editedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }

  private async presentReplies(
    viewer: Principal | null,
    rows: readonly ForumReplyRow[],
  ): Promise<ForumReply[]> {
    if (rows.length === 0) return [];
    const names = await this.names.displayNamesOf(authorsOf(rows));
    return rows.map((row) => {
      const published = row.status === 'published';
      const mine = viewer !== null && row.authorId === viewer.id;
      return {
        id: row.id,
        threadId: row.threadId,
        author:
          row.authorId === null || !published
            ? null
            : { id: row.authorId, displayName: names.get(row.authorId) ?? null },
        body: visibleBody(row.status, row.body),
        status: row.status,
        canEdit: mine && published,
        canDelete: mine && published,
        canReport: viewer !== null && !mine && published,
        editedAt: row.editedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      };
    });
  }
}

/* ------------------------------------------------------------------ pure */

function contextOf(country: string | null): ConfigContext {
  return country === null ? {} : { region: country };
}

/** A city a thread may be filed under: one that exists, is a city, and is somewhere JEIGER operates. */
function cityFieldError(city: CityFacts | null): ForumFieldError | null {
  if (city === null) {
    return { field: 'cityId', code: 'not_found', message: 'There is no such city.' };
  }
  if (city.kind !== 'city') {
    return { field: 'cityId', code: 'not_a_city', message: 'A board belongs to a city.' };
  }
  if (!city.supported) {
    return {
      field: 'cityId',
      code: 'unsupported',
      message: 'JEIGER is not open in that city yet.',
    };
  }
  return null;
}

/** Trim, and record a field error for empty or over-long text. */
function bounded(raw: string, field: string, max: number, errors: ForumFieldError[]): string {
  const text = raw.trim();
  if (text.length === 0) {
    errors.push({ field, code: 'required', message: 'This needs some text.' });
  } else if (text.length > max) {
    errors.push({
      field,
      code: 'too_long',
      message: `This may be at most ${String(max)} characters.`,
    });
  }
  return text;
}

function assertOpen(thread: ForumThreadRow): void {
  if (thread.status !== 'published') throw gone('thread');
  if (thread.lockedAt !== null) {
    throw new ForumRejectedError('locked', 'This thread is locked.');
  }
}

function gone(what: 'thread' | 'reply'): ForumRejectedError {
  return new ForumRejectedError('gone', `That ${what} was withdrawn or removed.`);
}

function notAuthor(what: 'thread' | 'reply'): ForumRejectedError {
  return new ForumRejectedError('not_author', `Only its author may change this ${what}.`);
}

function authorsOf(rows: readonly { readonly authorId: string | null }[]): string[] {
  return [...new Set(rows.map((row) => row.authorId).filter((id): id is string => id !== null))];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
