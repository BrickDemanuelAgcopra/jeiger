/**
 * P50 against a real PostgreSQL (`EVT-9`, `SOC-4`, `GRP-4`; ADR-058).
 *
 * The unit specs prove the rules over in-memory stores; this proves what those
 * can only imitate:
 *
 * 1. **The migration's invariants** — a tombstone has no text and only a
 *    tombstone; a thread is well-formed; a removal carries its reason; one
 *    open report per person (NULLS NOT DISTINCT for an opening post); a
 *    suppressed organizer holds no recognition — and its `down`.
 * 2. **The comment store's SQL** — hidden authors, recounts, the idempotent like
 *    and report inserts, the ended-events join retention walks, the cascade, and
 *    erasure's tombstoning.
 * 3. **The discussion store's SQL** — board order, activity recount, a
 *    decision on an opening post's reports (`reply_id IS NULL`), erasure and a
 *    moderator's erased lock.
 * 4. **The insights store and the event signal contributor** — member figures,
 *    the reputation upsert that never clears a suppression, and event counts
 *    inside the window.
 */

import { DataSource, QueryFailedError } from 'typeorm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { dataSourceOptionsFrom } from '../../src/infra/database/data-source.options.js';
import { CreateConfigAndAdminAudit1789000000000 } from '../../src/migrations/1789000000000-CreateConfigAndAdminAudit.js';
import { CreateNotificationTables1789000200000 } from '../../src/migrations/1789000200000-CreateNotificationTables.js';
import { CreateIdentityTables1789000300000 } from '../../src/migrations/1789000300000-CreateIdentityTables.js';
import { CreatePhoneOauthAndProfiles1789000400000 } from '../../src/migrations/1789000400000-CreatePhoneOauthAndProfiles.js';
import { CreateGeoHierarchy1789000800000 } from '../../src/migrations/1789000800000-CreateGeoHierarchy.js';
import { CreateTaxonomyAndCatalogs1789000900000 } from '../../src/migrations/1789000900000-CreateTaxonomyAndCatalogs.js';
import { CreateEventDrafts1789001600000 } from '../../src/migrations/1789001600000-CreateEventDrafts.js';
import { CreateGroupTables1789002400000 } from '../../src/migrations/1789002400000-CreateGroupTables.js';
import { CreateEventTables1789002500000 } from '../../src/migrations/1789002500000-CreateEventTables.js';
import { EventVisibility1789016900000 } from '../../src/migrations/1789016900000-EventVisibility.js';
import { EventThemeQuantity1789012860000 } from '../../src/migrations/1789012860000-EventThemeQuantity.js';
import { EventThemeVariant1789018240000 } from '../../src/migrations/1789018240000-EventThemeVariant.js';
import { NetworkEvents1789009500000 } from '../../src/migrations/1789009500000-NetworkEvents.js';
import { SuggestADate1789004600000 } from '../../src/migrations/1789004600000-SuggestADate.js';
import { CreateInvitationsAndProposalRounds1789002800000 } from '../../src/migrations/1789002800000-CreateInvitationsAndProposalRounds.js';
import { CreateGroupBranding1789006305000 } from '../../src/migrations/1789006305000-CreateGroupBranding.js';
import { EventRecurrenceOnlineCalendar1789003100000 } from '../../src/migrations/1789003100000-EventRecurrenceOnlineCalendar.js';
import { CommunityContentAndReputation1789003200000 } from '../../src/migrations/1789003200000-CommunityContentAndReputation.js';
import { EventCommentStore } from '../../src/modules/event/comments/event-comment.store.js';
import type { EventRow } from '../../src/modules/event/entities/event.entity.js';
import { EventStore } from '../../src/modules/event/event.store.js';
import { EventGroupSignalContributor } from '../../src/modules/event/signals/event-group-signal.contributor.js';
import { DiscussionStore } from '../../src/modules/group/discussions/discussion.store.js';
import { GroupInsightsStore } from '../../src/modules/group/insights/group-insights.store.js';
import { GroupStore } from '../../src/modules/group/group.store.js';

const env = {
  DATABASE_URL: process.env['DATABASE_URL'] ?? '',
  DATABASE_POOL_MAX: 5,
  OTEL_SERVICE_NAME: 'jeiger-api-integration',
};

const ORGANIZER = 'aaaaaaaa-0000-4000-8000-00000000f000';
const MEMBER = 'aaaaaaaa-0000-4000-8000-00000000f001';
const OTHER = 'aaaaaaaa-0000-4000-8000-00000000f002';
const MODERATOR = 'aaaaaaaa-0000-4000-8000-00000000f003';
const NOW = new Date('2030-06-01T08:00:00.000Z');
const DAY = 86_400_000;

async function sqlState(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
    return '';
  } catch (error) {
    if (error instanceof QueryFailedError)
      return (error.driverError as { code?: string }).code ?? '';
    throw error;
  }
}

describe('P50 community content and reputation', () => {
  let dataSource: DataSource;
  let events: EventStore;
  let comments: EventCommentStore;
  let discussions: DiscussionStore;
  let insights: GroupInsightsStore;
  let groups: GroupStore;

  beforeAll(async () => {
    dataSource = new DataSource(dataSourceOptionsFrom(env));
    await dataSource.initialize();
    await dataSource.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    await dataSource.query('CREATE EXTENSION IF NOT EXISTS postgis');
    const runner = dataSource.createQueryRunner();
    try {
      await new CreateConfigAndAdminAudit1789000000000().up(runner);
      await new CreateNotificationTables1789000200000().up(runner);
      await new CreateIdentityTables1789000300000().up(runner);
      await new CreatePhoneOauthAndProfiles1789000400000().up(runner);
      await new CreateGeoHierarchy1789000800000().up(runner);
      await new CreateTaxonomyAndCatalogs1789000900000().up(runner);
      await new CreateEventDrafts1789001600000().up(runner);
      await new CreateGroupTables1789002400000().up(runner);
      // P82 · `PAGE-1`: `GroupRow` declares `logo_media_id` and `website_url`.
      await new CreateGroupBranding1789006305000().up(runner);
      await new CreateEventTables1789002500000().up(runner);
      await new EventVisibility1789016900000().up(runner);
      await new EventThemeQuantity1789012860000().up(runner);
      await new EventThemeVariant1789018240000().up(runner);
      // P100b: `events.network_id` / `network_group_ids`, which the entity maps.
      await new NetworkEvents1789009500000().up(runner);
      await new SuggestADate1789004600000().up(runner);
      await new CreateInvitationsAndProposalRounds1789002800000().up(runner);
      await new EventRecurrenceOnlineCalendar1789003100000().up(runner);
      await new CommunityContentAndReputation1789003200000().up(runner);
    } finally {
      await runner.release();
    }
  }, 180_000);

  afterAll(async () => {
    if (dataSource.isInitialized) await dataSource.destroy();
  });

  beforeEach(async () => {
    await dataSource.query(
      `TRUNCATE event_comments, event_comment_likes, event_comment_reports, event_chats,
                group_discussions, group_discussion_replies, group_discussion_likes,
                group_discussion_reply_likes, group_discussion_follows, group_discussion_reports,
                group_statistics, organizer_reputation, events, groups CASCADE`,
    );
    events = new EventStore(dataSource);
    comments = new EventCommentStore(dataSource);
    discussions = new DiscussionStore(dataSource);
    insights = new GroupInsightsStore(dataSource);
    groups = new GroupStore(dataSource);
  });

  const insertEvent = (overrides: Partial<EventRow> = {}): Promise<EventRow> =>
    dataSource.transaction((manager) =>
      events.insert(
        {
          type: 'standard',
          status: 'published',
          title: 'Bake-off',
          startsAt: new Date(NOW.getTime() - 2 * DAY),
          durationMin: 120,
          timezone: 'Europe/Berlin',
          publishedAt: NOW,
          organizerUserId: ORGANIZER,
          currency: 'EUR',
          ...overrides,
        },
        manager,
      ),
    );

  const seedGroup = (overrides: Record<string, unknown> = {}) =>
    groups.insert({
      slug: 'tuesday-bakers',
      name: 'Tuesday Bakers',
      currency: 'EUR',
      createdBy: ORGANIZER,
      primaryOrganizerId: ORGANIZER,
      status: 'approved',
      ...overrides,
    } as never);

  const comment = (
    eventId: string,
    authorId: string,
    body: string,
    parent?: { id: string; rootId: string | null; depth: number },
  ) =>
    dataSource.transaction((manager) =>
      comments.insert(
        {
          eventId,
          parentId: parent?.id ?? null,
          rootId: parent === undefined ? null : (parent.rootId ?? parent.id),
          depth: parent === undefined ? 0 : parent.depth + 1,
          authorId,
          body,
        },
        manager,
      ),
    );

  describe('the migration’s invariants', () => {
    it('refuses a tombstone with text, a published post without, and a removal without a reason', async () => {
      const event = await insertEvent();
      const row = await comment(event.id, MEMBER, 'hello');
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE event_comments SET status = 'deleted' WHERE id = $1`, [row.id]),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(`UPDATE event_comments SET body = NULL WHERE id = $1`, [row.id]),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE event_comments SET status = 'removed', body = NULL WHERE id = $1`,
            [row.id],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE event_comments SET status = 'removed', body = NULL, removal_reason = 'spam' WHERE id = $1`,
            [row.id],
          ),
        ),
      ).toBe('');
    });

    it('refuses a reply without a root, or a top-level comment with depth', async () => {
      const event = await insertEvent();
      const top = await comment(event.id, MEMBER, 'top');
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO event_comments (event_id, parent_id, depth, author_id, body) VALUES ($1, $2, 1, $3, 'x')`,
            [event.id, top.id, MEMBER],
          ),
        ),
      ).toBe('23514');
      expect(
        await sqlState(() =>
          dataSource.query(
            `INSERT INTO event_comments (event_id, depth, author_id, body) VALUES ($1, 2, $2, 'x')`,
            [event.id, MEMBER],
          ),
        ),
      ).toBe('23514');
    });

    it('keeps one open report per person on an opening post, NULLS NOT DISTINCT', async () => {
      const group = await seedGroup();
      const discussion = await dataSource.transaction((manager) =>
        discussions.insertDiscussion(
          { groupId: group.id, authorId: MEMBER, title: 't', body: 'b' },
          manager,
        ),
      );
      const report = {
        groupId: group.id,
        discussionId: discussion.id,
        replyId: null,
        reporterId: OTHER,
        reason: 'spam',
        note: null,
        caseId: null,
      };
      expect(await discussions.insertReport(report)).toBe(true);
      expect(await discussions.insertReport(report)).toBe(false);
      expect((await discussions.openReports(group.id, 10)).length).toBe(1);
    });

    it('refuses a suppressed organizer who holds a recognition', async () => {
      await dataSource.transaction((manager) =>
        insights.setSuppressed(ORGANIZER, { reason: 'investigation', by: MODERATOR }, manager),
      );
      expect(
        await sqlState(() =>
          dataSource.query(
            `UPDATE organizer_reputation SET super_organizer = true WHERE user_id = $1`,
            [ORGANIZER],
          ),
        ),
      ).toBe('23514');
    });

    it('reverts and re-applies', async () => {
      const runner = dataSource.createQueryRunner();
      try {
        await new CommunityContentAndReputation1789003200000().down(runner);
        const [{ exists }] = (await dataSource.query(
          `SELECT to_regclass('event_comments') IS NOT NULL AS exists`,
        )) as [{ exists: boolean }];
        expect(exists).toBe(false);
        await new CommunityContentAndReputation1789003200000().up(runner);
      } finally {
        await runner.release();
      }
    });
  });

  describe('the comment store', () => {
    it('recounts replies, likes once per person, and files one open report per reporter', async () => {
      const event = await insertEvent();
      const top = await comment(event.id, MEMBER, 'top');
      const reply = await comment(event.id, OTHER, 'reply', top);
      await comment(event.id, OTHER, 'nested', reply);
      await dataSource.transaction((manager) => comments.recountReplies(top.id, manager));
      expect((await comments.findById(top.id))?.replyCount).toBe(1);

      expect(await dataSource.transaction((m) => comments.like(top.id, OTHER, m))).toBe(true);
      expect(await dataSource.transaction((m) => comments.like(top.id, OTHER, m))).toBe(false);
      expect(await dataSource.transaction((m) => comments.recountLikes(top.id, m))).toBe(1);
      expect([...(await comments.likedAmong(OTHER, [top.id, reply.id]))]).toEqual([top.id]);

      const report = {
        commentId: top.id,
        eventId: event.id,
        reporterId: OTHER,
        reason: 'spam',
        note: null,
        caseId: null,
      };
      expect(await comments.insertReport(report)).toBe(true);
      expect(await comments.insertReport(report)).toBe(false);
      await dataSource.transaction((m) =>
        comments.decideReports(
          { commentId: top.id },
          { status: 'resolved', decidedBy: ORGANIZER, reason: 'ok' },
          m,
        ),
      );
      expect(await comments.insertReport(report)).toBe(true);
    });

    it('pages top-level comments, leaving out hidden authors', async () => {
      const event = await insertEvent();
      await comment(event.id, MEMBER, 'one');
      await comment(event.id, OTHER, 'two');
      const page = await comments.topLevel(event.id, {
        sort: 'oldest',
        limit: 10,
        offset: 0,
        hiddenAuthors: [OTHER],
      });
      expect(page.rows.map((row) => row.body)).toEqual(['one']);
      expect(page.total).toBe(1);
    });

    it('finds events that ended before the cutoff, and deletes their threads with the replies', async () => {
      const old = await insertEvent({ startsAt: new Date(NOW.getTime() - 40 * DAY) });
      const recent = await insertEvent({ startsAt: new Date(NOW.getTime() - 10 * DAY) });
      const unstarted = await insertEvent({ status: 'draft', startsAt: null, publishedAt: null });
      const top = await comment(old.id, MEMBER, 'old');
      await comment(old.id, OTHER, 'old reply', top);
      await comment(recent.id, MEMBER, 'recent');
      await comment(unstarted.id, MEMBER, 'draft');
      await comments.recordChat(old.id, 'cccccccc-0000-4000-8000-00000000f001');
      await comments.recordChat(old.id, 'cccccccc-0000-4000-8000-00000000f002');

      const cutoff = new Date(NOW.getTime() - 30 * DAY);
      expect(await comments.endedWith('event_comments', cutoff, 10)).toEqual([old.id]);
      expect(await comments.endedWith('event_chats', cutoff, 10)).toEqual([old.id]);
      expect((await comments.chatFor(old.id))?.conversationId).toBe(
        'cccccccc-0000-4000-8000-00000000f001',
      );

      expect(await comments.deleteAllFor(old.id)).toBeGreaterThanOrEqual(1);
      const [{ count }] = (await dataSource.query(
        `SELECT count(*)::int AS count FROM event_comments WHERE event_id = $1`,
        [old.id],
      )) as [{ count: number }];
      expect(count).toBe(0);
    });

    it('tombstones an erased author’s published comments and keeps a removal’s reason', async () => {
      const event = await insertEvent();
      const top = await comment(event.id, OTHER, 'top');
      const mine = await comment(event.id, MEMBER, 'mine', top);
      const removed = await comment(event.id, MEMBER, 'removed');
      await dataSource.query(
        `UPDATE event_comments SET status = 'removed', body = NULL, removal_reason = 'spam', removed_by = $2 WHERE id = $1`,
        [removed.id, ORGANIZER],
      );

      const outcome = await dataSource.transaction((m) => comments.anonymiseAuthor(MEMBER, m));
      expect(outcome.changed).toBe(2);
      expect(outcome.parents).toEqual([top.id]);
      expect(await comments.findById(mine.id)).toMatchObject({
        authorId: null,
        body: null,
        status: 'deleted',
      });
      expect(await comments.findById(removed.id)).toMatchObject({
        authorId: null,
        status: 'removed',
        removalReason: 'spam',
      });

      expect(await dataSource.transaction((m) => comments.forgetDecider(ORGANIZER, m))).toBe(1);
    });
  });

  describe('the discussion store', () => {
    it('orders the board, recounts activity from published replies, and decides an opening post’s reports only', async () => {
      const group = await seedGroup();
      const first = await dataSource.transaction((m) =>
        discussions.insertDiscussion(
          { groupId: group.id, authorId: MEMBER, title: 'first', body: 'b' },
          m,
        ),
      );
      const second = await dataSource.transaction((m) =>
        discussions.insertDiscussion(
          { groupId: group.id, authorId: OTHER, title: 'second', body: 'b' },
          m,
        ),
      );
      await dataSource.query(
        `UPDATE group_discussions SET created_at = $2, last_activity_at = $2 WHERE id = $1`,
        [first.id, new Date(Date.now() - DAY)],
      );
      await dataSource.query(
        `UPDATE group_discussions SET created_at = $2, last_activity_at = $2 WHERE id = $1`,
        [second.id, new Date(Date.now() - 2 * DAY)],
      );

      const reply = await dataSource.transaction(async (m) => {
        const row = await discussions.insertReply(
          {
            discussionId: second.id,
            groupId: group.id,
            parentReplyId: null,
            authorId: MEMBER,
            body: 'bump',
          },
          m,
        );
        await discussions.recountDiscussion(second.id, m);
        return row;
      });

      const byActivity = await discussions.board(group.id, {
        sort: 'activity',
        limit: 10,
        offset: 0,
        hiddenAuthors: [],
      });
      expect(byActivity.rows.map((row) => row.title)).toEqual(['second', 'first']);
      expect((await discussions.findDiscussion(second.id))?.replyCount).toBe(1);
      const byNewest = await discussions.board(group.id, {
        sort: 'newest',
        limit: 10,
        offset: 0,
        hiddenAuthors: [OTHER],
      });
      expect(byNewest.rows.map((row) => row.title)).toEqual(['first']);

      await discussions.insertReport({
        groupId: group.id,
        discussionId: second.id,
        replyId: null,
        reporterId: OTHER,
        reason: 'x',
        note: null,
        caseId: null,
      });
      await discussions.insertReport({
        groupId: group.id,
        discussionId: second.id,
        replyId: reply.id,
        reporterId: OTHER,
        reason: 'x',
        note: null,
        caseId: null,
      });
      const decided = await dataSource.transaction((m) =>
        discussions.decideReports(
          { discussionId: second.id, replyId: null },
          { status: 'dismissed', decidedBy: MODERATOR, reason: 'fine' },
          m,
        ),
      );
      expect(decided).toBe(1);
      expect((await discussions.openReports(group.id, 10)).map((row) => row.replyId)).toEqual([
        reply.id,
      ]);
    });

    it('erases an author and a moderator without breaking a lock', async () => {
      const group = await seedGroup();
      const discussion = await dataSource.transaction((m) =>
        discussions.insertDiscussion(
          { groupId: group.id, authorId: MEMBER, title: 't', body: 'b' },
          m,
        ),
      );
      await dataSource.transaction((m) =>
        discussions.updateDiscussion(discussion.id, { lockedAt: NOW, lockedBy: MODERATOR }, m),
      );
      await dataSource.transaction((m) => discussions.likeDiscussion(discussion.id, OTHER, m));
      await discussions.follow(discussion.id, OTHER);

      const authored = await dataSource.transaction((m) => discussions.eraseAuthor(MEMBER, m));
      expect(authored).toMatchObject({ discussions: 1, replies: 0, touched: [discussion.id] });
      expect(await discussions.findDiscussion(discussion.id)).toMatchObject({
        status: 'deleted',
        title: null,
        body: null,
        authorId: null,
      });

      expect(await dataSource.transaction((m) => discussions.forgetModerator(MODERATOR, m))).toBe(
        1,
      );
      expect(await discussions.findDiscussion(discussion.id)).toMatchObject({ lockedBy: null });
      expect((await discussions.findDiscussion(discussion.id))?.lockedAt).not.toBeNull();

      const engagement = await dataSource.transaction((m) => discussions.eraseEngagement(OTHER, m));
      expect(engagement).toMatchObject({ likes: 1, follows: 1, likedDiscussions: [discussion.id] });
    });
  });

  describe('insights', () => {
    it('never clears a suppression when the nightly run saves a score', async () => {
      await dataSource.transaction((m) =>
        insights.setSuppressed(ORGANIZER, { reason: 'investigation', by: MODERATOR }, m),
      );
      await dataSource.transaction((m) =>
        insights.saveReputation(
          {
            userId: ORGANIZER,
            score: 95,
            components: { rating: 1, activity: 1, reliability: 1, community: 0.5 },
            eventsHeld: 12,
            eventsCancelled: 0,
            ratingCount: 20,
            groupsRun: 1,
            activeMembers: 50,
            superOrganizer: false,
            featured: false,
            computedAt: NOW,
          },
          m,
        ),
      );
      expect(await insights.reputationOf(ORGANIZER)).toMatchObject({
        score: 95,
        suppressed: true,
        suppressedReason: 'investigation',
      });
      expect(await insights.recognisedIds()).toEqual([]);

      await dataSource.transaction((m) => insights.setSuppressed(ORGANIZER, null, m));
      expect(await insights.reputationOf(ORGANIZER)).toMatchObject({
        suppressed: false,
        suppressedReason: null,
      });
    });

    it('counts members, the groups a Primary Organizer runs, and upserts statistics', async () => {
      const group = await seedGroup();
      await seedGroup({ slug: 'closed-one', name: 'Closed', status: 'closed' });
      await dataSource.query(
        `INSERT INTO group_members (group_id, user_id, status, joined_at, updated_at) VALUES
           ($1, $2, 'active', $4, $4), ($1, $3, 'left', $5, $4)`,
        [group.id, MEMBER, OTHER, new Date(), new Date(NOW.getTime() - 400 * DAY)],
      );
      expect(await insights.memberFigures(group.id, new Date(Date.now() - 30 * DAY))).toEqual({
        active: 1,
        joined: 1,
        left: 1,
      });
      expect((await insights.groupsRunBy(ORGANIZER)).map((row) => row.id)).toEqual([group.id]);
      expect(await insights.primaryOrganizerIds()).toEqual([ORGANIZER]);

      const row = {
        groupId: group.id,
        membersActive: 1,
        membersJoined30d: 1,
        membersLeft30d: 1,
        discussions: 0,
        discussionReplies: 0,
        eventsUpcoming: 0,
        eventsPast: 0,
        eventsCancelled: 0,
        attendance: 0,
        rating: 4.25,
        reviewCount: 8,
        computedAt: NOW,
      };
      await insights.saveStatistics(row);
      await insights.saveStatistics({ ...row, membersActive: 2 });
      expect(await insights.statisticsFor(group.id)).toMatchObject({
        membersActive: 2,
        rating: 4.25,
      });
    });

    it('counts a group’s events and an organizer’s held and cancelled events inside the window', async () => {
      const group = await seedGroup();
      await insertEvent({ groupId: group.id, startsAt: new Date(NOW.getTime() + DAY) });
      const held = await insertEvent({
        groupId: group.id,
        startsAt: new Date(NOW.getTime() - 10 * DAY),
      });
      await insertEvent({ groupId: group.id, startsAt: new Date(NOW.getTime() - 400 * DAY) });
      await insertEvent({
        groupId: group.id,
        status: 'cancelled',
        cancelledAt: new Date(NOW.getTime() - 5 * DAY),
        cancelReason: 'rain',
      });
      await insertEvent({ groupId: group.id, status: 'draft', publishedAt: null });

      const reviews = {
        aggregateFor: vi.fn(),
        aggregatesFor: vi.fn(
          async (_type: string, ids: readonly string[]) =>
            new Map(
              ids.map((id) => [
                id,
                id === held.id
                  ? { rating: 4, reviewCount: 10, displayed: true }
                  : { rating: null, reviewCount: 1, displayed: false },
              ]),
            ),
        ),
      };
      const contributor = new EventGroupSignalContributor(
        { register: vi.fn() } as never,
        dataSource,
        { get: vi.fn(async () => 5) } as never,
        reviews,
      );

      expect(await contributor.groupSignals(group.id, NOW)).toEqual({
        eventsUpcoming: 1,
        eventsPast: 2,
        eventsCancelled: 1,
      });
      expect(
        await contributor.organizerSignals(ORGANIZER, new Date(NOW.getTime() - 365 * DAY), NOW),
      ).toEqual({
        eventsHeld: 1,
        eventsCancelled: 1,
        ratingFractionSum: 8,
        ratingCount: 10,
      });
      expect(await contributor.organizerIds()).toEqual([ORGANIZER]);
    });
  });
});
