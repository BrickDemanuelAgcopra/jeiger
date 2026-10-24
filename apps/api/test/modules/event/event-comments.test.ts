/* oxlint-disable no-await-in-loop -- each step is a write the next assertion reads, in order. */
/**
 * Event comments — P50's acceptance criteria **threading, permissions and
 * retention** (`EVT-9`, `SOC-4`), over the real `EventComments`, the real
 * `EventAccess` and the real retention processor, with an in-memory store.
 *
 * | criterion | where |
 * |---|---|
 * | threading | "threads" — depth, root, the configured maximum, tombstones, counts |
 * | permissions | "who may do what" — reading, posting, editing, deleting, removing, blocks, flags on the view |
 * | retention | "retention" — unset keeps everything; a period deletes ended events' comments and chats, and nothing newer |
 *
 * Plus reports to Trust & Safety and the organizer queue, likes, notifications,
 * `trust.action remove_content`, and erasure.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { EventAccess } from '../../../src/modules/event/access/event-access.service.js';
import { EventCommentDataRightsContributor } from '../../../src/modules/event/comments/event-comment-data-rights.contributor.js';
import { EventCommentEnforcementListener } from '../../../src/modules/event/comments/event-comment-enforcement.listener.js';
import { EventComments } from '../../../src/modules/event/comments/event-comments.service.js';
import { EventContentRetentionProcessor } from '../../../src/modules/event/retention/event-content-retention.processor.js';
import { EventRejectedError } from '../../../src/modules/event/event-errors.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { TrustReportRefusedError } from '../../../src/modules/trust/reports/trust-reports.port.js';
import { catalogueConfig, FakeCommentStore, fakeRedis } from './support/comment-fakes.js';
import {
  eventRow,
  FakeEventStore,
  GROUP,
  MEMBER,
  ORGANIZER,
  OUTSIDER,
} from './support/event-fakes.js';

const STRANGER = 'aaaaaaaa-0000-4000-8000-0000000000b1';
const CASE = 'ca5eca5e-0000-4000-8000-000000000001';
const DAY = 86_400_000;

const as = (id: string): Principal => ({ id, userType: 'consumer' }) as Principal;

interface BuildOptions {
  readonly event?: Parameters<typeof eventRow>[0];
  readonly config?: Record<string, unknown>;
  readonly group?: { status: string; visibility: string };
  readonly members?: readonly string[];
  readonly blocked?: readonly (readonly [string, string])[];
  readonly brokenRedis?: boolean;
  readonly trust?: { file: ReturnType<typeof vi.fn> } | null;
  /** TASK-175: `meetup_guest_media`, and what the policy scan finds. */
  readonly screen?: { readonly on: boolean; readonly kinds: readonly string[] };
}

function build(options: BuildOptions = {}) {
  const events = new FakeEventStore();
  const event = events.seed(
    eventRow({ status: 'published', publishedAt: new Date(), ...options.event }),
  );
  const rbac = { can: vi.fn(async () => false) };
  const groups = {
    contextFor: vi.fn(async () =>
      options.group === undefined ? undefined : { ...options.group, name: 'g', slug: 'g' },
    ),
    contextsFor: vi.fn(),
    activeMemberIds: vi.fn(),
    isActiveMember: vi.fn(async (_group: string, userId: string) =>
      (options.members ?? []).includes(userId),
    ),
  };
  const access = new EventAccess(
    events as never,
    rbac as never,
    groups as never,
    {} as never,
    { isAccepted: async () => false, isLive: async () => false } as never,
    { isOn: async () => false } as never,
  );
  const store = new FakeCommentStore();
  store.events = events.eventRows;
  const config = catalogueConfig(options.config);
  const contexts = { forLocation: vi.fn(async () => ({})) };
  const notifications = {
    trigger: vi.fn(async (_trigger: unknown) => ({ notificationId: 'n', enqueued: 1 })),
  };
  const redis = fakeRedis({ broken: options.brokenRedis ?? false });
  const names = {
    displayNamesOf: vi.fn(
      async (ids: readonly string[]) => new Map(ids.map((id) => [id, `Name ${id.slice(-2)}`])),
    ),
  };
  const blockedPairs = options.blocked ?? [];
  const isBlocked = (a: string, b: string): boolean =>
    blockedPairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  const graph = {
    isBlockedEitherWay: vi.fn(async (a: string, b: string) => isBlocked(a, b)),
    blockedIdsFor: vi.fn(async (userId: string) =>
      blockedPairs.flatMap(([x, y]) => (x === userId ? [y] : y === userId ? [x] : [])),
    ),
    areFriends: vi.fn(async () => false),
  };
  const trust =
    options.trust === null
      ? undefined
      : (options.trust ?? { file: vi.fn(async () => ({ reportId: 'r1', caseId: CASE })) });
  const policy = {
    scan: vi.fn(async () => ({
      findings: (options.screen?.kinds ?? []).map((kind) => ({
        kind,
        field: 'body',
        excerpt: '',
        confidence: 1,
      })),
      score: 0,
    })),
  };
  const comments = new EventComments(
    store as never,
    access,
    config as never,
    contexts as never,
    notifications as never,
    redis as never,
    names,
    graph,
    trust as never,
    { isOn: vi.fn(async () => options.screen?.on ?? false) } as never,
    policy as never,
  );
  return { comments, store, events, event, notifications, redis, trust, config, graph, policy };
}

async function rejection(promise: Promise<unknown>): Promise<EventRejectedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof EventRejectedError) return error;
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('threads (P50 acceptance: threading)', () => {
  it('nests a reply under its parent with depth and root, and recounts the parent', async () => {
    const { comments, store, event } = build();
    const top = await comments.create(as(MEMBER), event.id, { body: 'Who is bringing flour?' });
    const reply = await comments.create(as(OUTSIDER), event.id, { body: 'Me', parentId: top.id });
    const nested = await comments.create(as(MEMBER), event.id, {
      body: 'Great',
      parentId: reply.id,
    });

    expect([top.depth, top.parentId, top.rootId]).toEqual([0, null, null]);
    expect([reply.depth, reply.parentId, reply.rootId]).toEqual([1, top.id, top.id]);
    expect([nested.depth, nested.parentId, nested.rootId]).toEqual([2, reply.id, top.id]);
    expect(store.comments.get(top.id)?.replyCount).toBe(1);
    expect(store.comments.get(reply.id)?.replyCount).toBe(1);
  });

  it('refuses a reply past event.comment_thread_max_depth, and every reply at 0', async () => {
    const { comments, event } = build();
    const top = await comments.create(as(MEMBER), event.id, { body: 'a' });
    const one = await comments.create(as(MEMBER), event.id, { body: 'b', parentId: top.id });
    const two = await comments.create(as(MEMBER), event.id, { body: 'c', parentId: one.id });
    expect(two.canReply).toBe(false);
    const refused = await rejection(
      comments.create(as(MEMBER), event.id, { body: 'd', parentId: two.id }),
    );
    expect(refused.reason).toBe('invalid');

    const flat = build({ config: { 'event.comment_thread_max_depth': 0 } });
    const only = await flat.comments.create(as(MEMBER), flat.event.id, { body: 'a' });
    expect(only.canReply).toBe(false);
    expect(
      (
        await rejection(
          flat.comments.create(as(MEMBER), flat.event.id, { body: 'b', parentId: only.id }),
        )
      ).message,
    ).toMatch(/switched off/u);
  });

  it('refuses a reply to a deleted or removed comment, and to one on another event', async () => {
    const { comments, store, events, event } = build();
    const top = await comments.create(as(MEMBER), event.id, { body: 'a' });
    await store.update(top.id, { status: 'removed', body: null, removalReason: 'spam' });
    expect(
      (await rejection(comments.create(as(OUTSIDER), event.id, { body: 'b', parentId: top.id })))
        .reason,
    ).toBe('illegal_transition');

    const other = events.seed(
      eventRow({ id: 'eeeeeeee-0000-4000-8000-0000000000e2', status: 'published' }),
    );
    const elsewhere = await comments.create(as(MEMBER), other.id, { body: 'x' });
    expect(
      (
        await rejection(
          comments.create(as(MEMBER), event.id, { body: 'y', parentId: elsewhere.id }),
        )
      ).reason,
    ).toBe('not_found');
  });

  it('leaves a tombstone when the author deletes a comment with replies, and removes one without', async () => {
    const { comments, store, event } = build();
    const top = await comments.create(as(MEMBER), event.id, { body: 'a' });
    const reply = await comments.create(as(OUTSIDER), event.id, { body: 'b', parentId: top.id });
    const lonely = await comments.create(as(MEMBER), event.id, { body: 'c' });

    await comments.delete(as(MEMBER), top.id);
    await comments.delete(as(MEMBER), lonely.id);

    expect(store.comments.get(top.id)).toMatchObject({ status: 'deleted', body: null });
    expect(store.comments.has(lonely.id)).toBe(false);
    expect(store.comments.has(reply.id)).toBe(true);

    const page = await comments.list(null, event.id, { sort: 'oldest' });
    expect(page.items.map((item) => [item.status, item.body, item.author])).toEqual([
      ['deleted', null, null],
    ]);
    const replies = await comments.replies(null, top.id);
    expect(replies.items.map((item) => item.body)).toEqual(['b']);
  });

  it('recounts the parent when a reply is deleted', async () => {
    const { comments, store, event } = build();
    const top = await comments.create(as(MEMBER), event.id, { body: 'a' });
    const reply = await comments.create(as(OUTSIDER), event.id, { body: 'b', parentId: top.id });
    expect(store.comments.get(top.id)?.replyCount).toBe(1);
    await comments.delete(as(OUTSIDER), reply.id);
    expect(store.comments.get(top.id)?.replyCount).toBe(0);
  });

  it('pages top-level comments newest first by default, oldest on request', async () => {
    const { comments, event } = build();
    for (const body of ['one', 'two', 'three']) {
      await comments.create(as(MEMBER), event.id, { body });
    }
    expect((await comments.list(null, event.id)).items.map((item) => item.body)).toEqual([
      'three',
      'two',
      'one',
    ]);
    const page = await comments.list(null, event.id, { sort: 'oldest', limit: 2, offset: 1 });
    expect(page.items.map((item) => item.body)).toEqual(['two', 'three']);
    expect(page.total).toBe(3);
  });
});

describe('who may do what (P50 acceptance: permissions)', () => {
  it('lets anybody read a public event, and 404s a private group’s event to an outsider', async () => {
    const open = build();
    await open.comments.create(as(MEMBER), open.event.id, { body: 'hi' });
    expect((await open.comments.list(null, open.event.id)).total).toBe(1);

    const privateGroup = build({
      event: { groupId: GROUP },
      group: { status: 'approved', visibility: 'private' },
      members: [MEMBER],
    });
    await privateGroup.comments.create(as(MEMBER), privateGroup.event.id, { body: 'members only' });
    expect((await rejection(privateGroup.comments.list(null, privateGroup.event.id))).reason).toBe(
      'not_found',
    );
    expect(
      (await rejection(privateGroup.comments.list(as(OUTSIDER), privateGroup.event.id))).reason,
    ).toBe('not_found');
    expect(
      (
        await rejection(
          privateGroup.comments.create(as(OUTSIDER), privateGroup.event.id, { body: 'x' }),
        )
      ).reason,
    ).toBe('not_found');
  });

  it('takes new comments on a published event only, and only while comments are enabled', async () => {
    const cancelled = build({ event: { status: 'cancelled' } });
    expect(
      (await rejection(cancelled.comments.create(as(MEMBER), cancelled.event.id, { body: 'x' })))
        .reason,
    ).toBe('illegal_transition');

    const off = build({ config: { 'event.comments_enabled': false } });
    expect(
      (await rejection(off.comments.create(as(MEMBER), off.event.id, { body: 'x' }))).reason,
    ).toBe('not_permitted');
  });

  it('bounds a comment by event.comment_max_length', async () => {
    const { comments, event } = build({ config: { 'event.comment_max_length': 50 } });
    expect(
      (await rejection(comments.create(as(MEMBER), event.id, { body: 'x'.repeat(51) }))).reason,
    ).toBe('invalid');
    expect(
      (await comments.create(as(MEMBER), event.id, { body: `  ${'x'.repeat(50)}  ` })).body,
    ).toHaveLength(50);
  });

  it('lets only the author edit or delete, and only the event’s editors remove', async () => {
    const { comments, store, event } = build();
    const mine = await comments.create(as(MEMBER), event.id, { body: 'original' });

    expect((await rejection(comments.update(as(OUTSIDER), mine.id, 'hijack'))).reason).toBe(
      'not_permitted',
    );
    expect((await rejection(comments.delete(as(ORGANIZER), mine.id))).reason).toBe('not_permitted');
    expect((await comments.update(as(MEMBER), mine.id, 'edited')).body).toBe('edited');

    expect((await rejection(comments.remove(as(OUTSIDER), mine.id, 'spam'))).reason).toBe(
      'not_found',
    );
    await comments.remove(as(ORGANIZER), mine.id, 'off topic');
    expect(store.comments.get(mine.id)).toMatchObject({
      status: 'removed',
      body: null,
      removedBy: ORGANIZER,
      removalReason: 'off topic',
    });
    expect((await rejection(comments.update(as(MEMBER), mine.id, 'back'))).reason).toBe(
      'not_permitted',
    );
  });

  it('tells each viewer what they may do with a comment', async () => {
    const { comments, event } = build();
    await comments.create(as(MEMBER), event.id, { body: 'hello' });

    const [asAuthor] = (await comments.list(as(MEMBER), event.id)).items;
    const [asOrganizer] = (await comments.list(as(ORGANIZER), event.id)).items;
    const [anonymous] = (await comments.list(null, event.id)).items;

    expect(asAuthor).toMatchObject({
      canEdit: true,
      canDelete: true,
      canModerate: false,
      canReply: true,
    });
    expect(asOrganizer).toMatchObject({
      canEdit: false,
      canDelete: false,
      canModerate: true,
      canReply: true,
    });
    expect(anonymous).toMatchObject({
      canEdit: false,
      canDelete: false,
      canModerate: false,
      canReply: false,
    });
  });

  it('hides a blocked author’s comments both ways, and refuses replying to one', async () => {
    const { comments, event } = build({ blocked: [[MEMBER, STRANGER]] });
    const theirs = await comments.create(as(STRANGER), event.id, {
      body: 'from a blocked account',
    });
    await comments.create(as(OUTSIDER), event.id, { body: 'visible' });

    expect((await comments.list(as(MEMBER), event.id)).items.map((item) => item.body)).toEqual([
      'visible',
    ]);
    expect((await comments.list(as(OUTSIDER), event.id)).total).toBe(2);
    expect(
      (await rejection(comments.create(as(MEMBER), event.id, { body: 'x', parentId: theirs.id })))
        .reason,
    ).toBe('not_found');
    expect((await rejection(comments.replies(as(MEMBER), theirs.id))).reason).toBe('not_found');
  });

  it('refuses posting past event.comment_rate_per_hour, and while Redis is unreachable', async () => {
    const limited = build({ config: { 'event.comment_rate_per_hour': 2 } });
    await limited.comments.create(as(MEMBER), limited.event.id, { body: 'a' });
    await limited.comments.create(as(MEMBER), limited.event.id, { body: 'b' });
    const third = await rejection(
      limited.comments.create(as(MEMBER), limited.event.id, { body: 'c' }),
    );
    expect(third.reason).toBe('throttled');
    expect(third.details?.retryAfter).toBeGreaterThan(0);

    const down = build({ brokenRedis: true });
    expect(
      (await rejection(down.comments.create(as(MEMBER), down.event.id, { body: 'a' }))).reason,
    ).toBe('throttled');
  });
});

describe('likes and notifications', () => {
  it('counts one like per person and tells the author once, never themselves', async () => {
    const { comments, event, notifications } = build();
    const comment = await comments.create(as(MEMBER), event.id, { body: 'a' });
    notifications.trigger.mockClear();

    expect(await comments.like(as(OUTSIDER), comment.id)).toBe(1);
    expect(await comments.like(as(OUTSIDER), comment.id)).toBe(1);
    expect(await comments.like(as(MEMBER), comment.id)).toBe(2);
    expect(notifications.trigger).toHaveBeenCalledTimes(1);
    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'reviews_content.like',
        recipients: [{ userId: MEMBER }],
        idempotencyKey: `event-comment-like:${comment.id}:${OUTSIDER}`,
      }),
    );
    expect(await comments.unlike(as(OUTSIDER), comment.id)).toBe(1);
  });

  it('tells the organizer about a comment and the parent’s author about a reply', async () => {
    const { comments, event, notifications } = build();
    const top = await comments.create(as(MEMBER), event.id, { body: 'a' });
    await comments.create(as(OUTSIDER), event.id, { body: 'b', parentId: top.id });
    await comments.create(as(ORGANIZER), event.id, { body: 'organizer’s own' });

    const calls = notifications.trigger.mock.calls.map(
      ([trigger]) => trigger as Record<string, unknown>,
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({
      templateKey: 'reviews_content.comment',
      recipients: [{ userId: ORGANIZER }],
      variables: expect.objectContaining({ isReply: '' }),
    });
    expect(calls[1]).toMatchObject({
      recipients: [{ userId: MEMBER }],
      variables: expect.objectContaining({ isReply: 'yes' }),
    });
  });
});

describe('reports and moderation', () => {
  it('files with Trust & Safety as a comment, then queues it for the organizer with the case id', async () => {
    const { comments, event, trust, store } = build();
    const comment = await comments.create(as(MEMBER), event.id, { body: 'rude' });
    await comments.report(
      as(OUTSIDER),
      comment.id,
      { reason: 'harassment', note: 'see above' },
      { region: 'DE' },
    );

    expect(trust?.file).toHaveBeenCalledWith(
      OUTSIDER,
      { entityType: 'comment', entityId: comment.id, reason: 'harassment', note: 'see above' },
      { region: 'DE' },
    );
    const queue = await comments.openReports(as(ORGANIZER), event.id);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({ caseId: CASE, reporterId: OUTSIDER });
    expect((await rejection(comments.openReports(as(OUTSIDER), event.id))).reason).toBe(
      'not_found',
    );

    await comments.report(as(OUTSIDER), comment.id, { reason: 'harassment' }, {});
    expect(store.reports).toHaveLength(1);
  });

  it('refuses reporting your own comment, and passes trust’s rate limit on as a 429', async () => {
    const limited = {
      file: vi.fn(async () => {
        throw new TrustReportRefusedError('rate_limited', 'Too many reports today.');
      }),
    };
    const { comments, event } = build({ trust: limited });
    const comment = await comments.create(as(MEMBER), event.id, { body: 'a' });
    expect(
      (await rejection(comments.report(as(MEMBER), comment.id, { reason: 'spam' }, {}))).reason,
    ).toBe('invalid');
    expect(
      (await rejection(comments.report(as(OUTSIDER), comment.id, { reason: 'spam' }, {}))).reason,
    ).toBe('throttled');
  });

  it('resolves a report by removing the comment, which resolves every open report on it', async () => {
    const { comments, event, store } = build();
    const comment = await comments.create(as(MEMBER), event.id, { body: 'a' });
    await comments.report(as(OUTSIDER), comment.id, { reason: 'spam' }, {});
    await comments.report(as(STRANGER), comment.id, { reason: 'spam' }, {});
    const [first] = store.reports;

    await comments.decideReport(as(ORGANIZER), first?.id as string, {
      decision: 'resolved',
      removePost: true,
      reason: 'spam',
    });
    expect(store.comments.get(comment.id)?.status).toBe('removed');
    expect(store.reports.map((row) => row.status)).toEqual(['resolved', 'resolved']);
    expect(
      (
        await rejection(
          comments.decideReport(as(ORGANIZER), first?.id as string, {
            decision: 'dismissed',
            reason: 'late',
          }),
        )
      ).reason,
    ).toBe('illegal_transition');
  });

  it('applies trust.action remove_content on a comment, once', async () => {
    const { comments, event, store } = build();
    const top = await comments.create(as(MEMBER), event.id, { body: 'a' });
    const reply = await comments.create(as(OUTSIDER), event.id, { body: 'b', parentId: top.id });
    const listener = new EventCommentEnforcementListener(comments);
    const envelope = {
      payload: {
        action: 'remove_content',
        targetType: 'comment',
        targetId: reply.id,
        actorId: STRANGER,
        reason: 'hate',
      },
    } as never;

    await listener.handle(envelope);
    await listener.handle(envelope);
    await listener.handle({
      payload: { action: 'remove_content', targetType: 'media', targetId: top.id },
    } as never);

    expect(store.comments.get(reply.id)).toMatchObject({
      status: 'removed',
      removalReason: 'hate',
    });
    expect(store.comments.get(top.id)).toMatchObject({ status: 'published', replyCount: 0 });
  });
});

describe('retention (P50 acceptance: retention)', () => {
  let now: Date;
  beforeEach(() => {
    now = new Date('2026-09-14T12:00:00Z');
  });

  function world(config: Record<string, unknown>) {
    const built = build({ config });
    const endedLongAgo = built.events.seed(
      eventRow({
        id: 'eeeeeeee-0000-4000-8000-0000000000a1',
        status: 'published',
        startsAt: new Date(now.getTime() - 40 * DAY),
        durationMin: 120,
      }),
    );
    const endedRecently = built.events.seed(
      eventRow({
        id: 'eeeeeeee-0000-4000-8000-0000000000a2',
        status: 'published',
        startsAt: new Date(now.getTime() - 10 * DAY),
        durationMin: 120,
      }),
    );
    const chats = {
      deleteFor: vi.fn(async (eventId: string) => built.store.forgetChat(eventId).then(() => true)),
    };
    const processor = new EventContentRetentionProcessor(
      { add: vi.fn(async () => undefined) } as never,
      built.store as never,
      chats as never,
      built.config as never,
    );
    return { ...built, endedLongAgo, endedRecently, processor, chats };
  }

  it('keeps everything while no period is configured', async () => {
    const { store, processor, endedLongAgo } = world({});
    await store.insert({
      eventId: endedLongAgo.id,
      parentId: null,
      rootId: null,
      depth: 0,
      authorId: MEMBER,
      body: 'old',
    });
    await store.recordChat(endedLongAgo.id, 'conv-1');

    const result = await processor.sweep(now);

    expect(result).toMatchObject({ comments: { enabled: false }, chats: { enabled: false } });
    expect(store.comments.size).toBe(1);
    expect(store.chats.size).toBe(1);
  });

  it('deletes the comments and chat of an event that ended more than the period ago, and nothing newer', async () => {
    const { store, processor, chats, endedLongAgo, endedRecently } = world({
      'event.comment_retention_days': 30,
      'event.chat_retention_days': 30,
    });
    const old = await store.insert({
      eventId: endedLongAgo.id,
      parentId: null,
      rootId: null,
      depth: 0,
      authorId: MEMBER,
      body: 'old',
    });
    await store.insert({
      eventId: endedLongAgo.id,
      parentId: old.id,
      rootId: old.id,
      depth: 1,
      authorId: OUTSIDER,
      body: 'reply',
    });
    const recent = await store.insert({
      eventId: endedRecently.id,
      parentId: null,
      rootId: null,
      depth: 0,
      authorId: MEMBER,
      body: 'recent',
    });
    await store.recordChat(endedLongAgo.id, 'conv-old');
    await store.recordChat(endedRecently.id, 'conv-recent');

    const result = await processor.sweep(now);

    expect(result.comments).toEqual({ enabled: true, events: 1, rows: 2 });
    expect(result.chats).toEqual({ enabled: true, events: 1 });
    expect([...store.comments.keys()]).toEqual([recent.id]);
    expect(chats.deleteFor).toHaveBeenCalledWith(endedLongAgo.id);
    expect(chats.deleteFor).not.toHaveBeenCalledWith(endedRecently.id);
  });

  it('measures the period from the event’s end, not its start', async () => {
    const { store, processor, events } = world({ 'event.comment_retention_days': 30 });
    const longEvent = events.seed(
      eventRow({
        id: 'eeeeeeee-0000-4000-8000-0000000000a3',
        startsAt: new Date(now.getTime() - 31 * DAY),
        durationMin: 2 * 24 * 60,
      }),
    );
    await store.insert({
      eventId: longEvent.id,
      parentId: null,
      rootId: null,
      depth: 0,
      authorId: MEMBER,
      body: 'x',
    });
    expect((await processor.sweep(now)).comments.rows).toBe(0);
  });
});

describe('erasure', () => {
  it('tombstones what the person wrote, drops their likes and reports, and recounts', async () => {
    const { comments, store, event } = build();
    const top = await comments.create(as(OUTSIDER), event.id, { body: 'a' });
    await comments.create(as(MEMBER), event.id, { body: 'mine', parentId: top.id });
    await comments.like(as(MEMBER), top.id);
    await comments.report(as(MEMBER), top.id, { reason: 'spam' }, {});

    let erase: ((userId: string) => Promise<unknown>) | undefined;
    const registry = {
      register: vi.fn(
        (entry: { erase: (userId: string) => Promise<unknown> }) => (erase = entry.erase),
      ),
    };
    new EventCommentDataRightsContributor(registry as never, store as never).onModuleInit();
    const outcome = await erase?.(MEMBER);

    expect(outcome).toMatchObject({
      removed: { event_comment_likes: 1, event_comment_reports: 1 },
      retained: { event_comments_anonymised: 1 },
    });
    expect([...store.comments.values()].find((row) => row.parentId === top.id)).toMatchObject({
      authorId: null,
      body: null,
      status: 'deleted',
    });
    expect(store.comments.get(top.id)).toMatchObject({ likeCount: 0, replyCount: 0 });
  });
});

describe('a Meetup’s comments, screened before they show (TASK-175 · EVT-16, q1284)', () => {
  it('refuses a comment with a prohibited term on a Meetup, and stores nothing', async () => {
    const { comments, event, store, policy } = build({
      event: { type: 'meetup' },
      screen: { on: true, kinds: ['prohibited_term', 'external_link'] },
    });
    const refused = await rejection(comments.create(as(MEMBER), event.id, { body: 'nope' }));
    expect(refused.reason).toBe('invalid');
    expect(refused.details).toMatchObject({ field: 'body', problem: 'prohibited_term' });
    expect(policy.scan).toHaveBeenCalledWith(
      { surface: 'event_comment', fields: { body: 'nope' } },
      expect.anything(),
    );
    expect(store.comments.size).toBe(0);
  });

  it('lets links and contact details through — guests share them on purpose', async () => {
    const { comments, event } = build({
      event: { type: 'meetup' },
      screen: { on: true, kinds: ['external_link', 'contact_details'] },
    });
    const posted = await comments.create(as(MEMBER), event.id, { body: 'https://x.example' });
    expect(posted.body).toBe('https://x.example');
  });

  it('leaves every other event, and a Meetup while the flag is off, to publish-then-moderate', async () => {
    const other = build({ screen: { on: true, kinds: ['prohibited_term'] } });
    await other.comments.create(as(MEMBER), other.event.id, { body: 'a' });
    expect(other.policy.scan).not.toHaveBeenCalled();
    const off = build({
      event: { type: 'meetup' },
      screen: { on: false, kinds: ['prohibited_term'] },
    });
    await off.comments.create(as(MEMBER), off.event.id, { body: 'a' });
    expect(off.policy.scan).not.toHaveBeenCalled();
  });
});
