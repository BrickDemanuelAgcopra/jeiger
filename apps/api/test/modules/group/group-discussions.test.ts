/* oxlint-disable no-await-in-loop -- each step is a write the next assertion reads, in order. */
/**
 * Group discussions — P50's acceptance criteria **threading and permissions**
 * for the group half of `SOC-4` and `GRP-4`, over the real `DiscussionService`
 * and the real `GroupViewerService`, with in-memory stores.
 *
 * | who | read | post, reply, like, follow | reply to a locked one | lock, remove, queue |
 * |---|---|---|---|---|
 * | anonymous (public group) | ✓ | — | — | — |
 * | outsider (public group) | ✓ | refused `not_member` | — | — |
 * | outsider (private group hiding discussions) | 404 | 404 | — | — |
 * | member | ✓ | ✓ | refused `locked` | refused |
 * | `permission.discussion.moderate` | ✓ | ✓ | ✓ | ✓ |
 */

import { describe, expect, it, vi } from 'vitest';

import { DiscussionEnforcementListener } from '../../../src/modules/group/discussions/discussion-enforcement.listener.js';
import {
  DiscussionRejectedError,
  DiscussionService,
} from '../../../src/modules/group/discussions/discussion.service.js';
import { GroupViewerService } from '../../../src/modules/group/group-viewer.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { catalogueConfig, fakeRedis } from '../event/support/comment-fakes.js';
import { FakeDiscussionStore } from './support/discussion-fakes.js';
import {
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  memberRow,
  ORGANIZER,
  OUTSIDER,
} from './support/group-fakes.js';

const SECOND_MEMBER = 'aaaaaaaa-0000-4000-8000-0000000000d2';
const CASE = 'ca5eca5e-0000-4000-8000-000000000009';
const as = (id: string): Principal => ({ id, userType: 'consumer' }) as Principal;

function build(
  options: {
    group?: Parameters<typeof groupRow>[0];
    config?: Record<string, unknown>;
    moderators?: readonly string[];
  } = {},
) {
  const groups = new FakeGroupStore();
  const group = groups.seedGroup(groupRow(options.group));
  groups.seedMember(memberRow({ userId: MEMBER }));
  groups.seedMember(
    memberRow({ id: 'eeeeeeee-0000-4000-8000-0000000000d2', userId: SECOND_MEMBER }),
  );
  const moderators = options.moderators ?? [ORGANIZER];
  const rbac = {
    can: vi.fn(
      async (userId: string, permission: string) =>
        moderators.includes(userId) &&
        (permission === 'permission.discussion.moderate' || permission === 'permission.group.edit'),
    ),
  };
  const groupService = {
    findByIdOrSlug: async (id: string) => groups.findById(id),
    configContext: async () => ({}),
  };
  const viewer = new GroupViewerService(groupService as never, groups as never, rbac as never);
  const store = new FakeDiscussionStore();
  const notifications = {
    trigger: vi.fn(async (_trigger: unknown) => ({ notificationId: 'n', enqueued: 1 })),
  };
  const trust = { file: vi.fn(async () => ({ reportId: 'r', caseId: CASE })) };
  const names = {
    displayNamesOf: vi.fn(
      async (ids: readonly string[]) => new Map(ids.map((id) => [id, `N${id.slice(-2)}`])),
    ),
  };
  const service = new DiscussionService(
    store as never,
    viewer,
    groupService as never,
    rbac as never,
    catalogueConfig(options.config) as never,
    notifications as never,
    fakeRedis() as never,
    names,
    undefined,
    trust,
  );
  return { service, store, group, notifications, trust };
}

async function rejection(promise: Promise<unknown>): Promise<{ reason: string; name: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DiscussionRejectedError) return error;
    if (error instanceof Error && error.name === 'NotFoundException')
      return { reason: 'not_found', name: error.name };
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('who may take part (P50 acceptance: permissions)', () => {
  it('lets anybody read a public group’s board and only members and organizers post', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, {
      title: 'Sourdough starters',
      body: 'Share yours',
    });
    await service.create(as(ORGANIZER), GROUP, { title: 'Schedule', body: 'Tuesdays at 7' });

    expect((await service.board(null, GROUP, {})).total).toBe(2);
    expect(
      (await rejection(service.create(as(OUTSIDER), GROUP, { title: 't', body: 'b' }))).reason,
    ).toBe('not_member');
    expect(
      (await rejection(service.reply(as(OUTSIDER), GROUP, started.id, { body: 'x' }))).reason,
    ).toBe('not_member');
    expect(
      (
        await rejection(
          service.like(as(OUTSIDER), GROUP, { kind: 'discussion', id: started.id }, true),
        )
      ).reason,
    ).toBe('not_member');
    expect((await rejection(service.follow(as(OUTSIDER), GROUP, started.id, true))).reason).toBe(
      'not_member',
    );
  });

  it('404s a private group’s discussions to an outsider when it hides them', async () => {
    const { service } = build({
      group: { visibility: 'private', hiddenSections: ['discussions'] },
    });
    const started = await service.create(as(MEMBER), GROUP, {
      title: 'Private',
      body: 'members only',
    });

    expect((await rejection(service.board(null, GROUP, {}))).reason).toBe('not_found');
    expect((await rejection(service.get(as(OUTSIDER), GROUP, started.id))).reason).toBe(
      'not_found',
    );
    expect((await service.board(as(SECOND_MEMBER), GROUP, {})).total).toBe(1);
  });

  it('refuses new posts while discussions are switched off', async () => {
    const off = build({ config: { 'group.discussions_enabled': false } });
    expect(
      (await rejection(off.service.create(as(MEMBER), GROUP, { title: 't', body: 'b' }))).reason,
    ).toBe('disabled');
  });

  it('closes a locked discussion to members but not to its moderators', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, {
      title: 'Heated',
      body: 'Rye or wheat?',
    });

    expect((await rejection(service.setLocked(as(MEMBER), GROUP, started.id, true))).reason).toBe(
      'not_member',
    );
    const locked = await service.setLocked(as(ORGANIZER), GROUP, started.id, true);
    expect(locked.locked).toBe(true);

    expect(
      (await rejection(service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'Rye!' })))
        .reason,
    ).toBe('locked');
    expect(
      (
        await rejection(
          service.like(as(SECOND_MEMBER), GROUP, { kind: 'discussion', id: started.id }, true),
        )
      ).reason,
    ).toBe('locked');
    expect((await service.get(as(SECOND_MEMBER), GROUP, started.id)).canReply).toBe(false);
    expect(
      (await service.reply(as(ORGANIZER), GROUP, started.id, { body: 'Closing this.' })).body,
    ).toBe('Closing this.');

    await service.setLocked(as(ORGANIZER), GROUP, started.id, false);
    expect((await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'Rye!' })).body).toBe(
      'Rye!',
    );
  });

  it('lets only the author edit or delete, and only moderators remove', async () => {
    const { service, store } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 'Mine', body: 'original' });

    expect(
      (await rejection(service.update(as(SECOND_MEMBER), GROUP, started.id, { body: 'x' }))).reason,
    ).toBe('not_author');
    expect((await rejection(service.delete(as(ORGANIZER), GROUP, started.id))).reason).toBe(
      'not_author',
    );
    expect(
      (await service.update(as(MEMBER), GROUP, started.id, { title: 'Mine, edited' })).title,
    ).toBe('Mine, edited');

    expect(
      (
        await rejection(
          service.remove(as(SECOND_MEMBER), GROUP, { kind: 'discussion', id: started.id }, 'spam'),
        )
      ).reason,
    ).toBe('not_member');
    await service.remove(as(ORGANIZER), GROUP, { kind: 'discussion', id: started.id }, 'off topic');
    expect(store.discussions.get(started.id)).toMatchObject({
      status: 'removed',
      title: null,
      body: null,
    });
    const view = await service.get(null, GROUP, started.id);
    expect([view.title, view.body, view.author, view.canReply]).toEqual([null, null, null, false]);
  });
});

describe('threads (P50 acceptance: threading)', () => {
  it('takes replies to the post and to a top-level reply, and nothing deeper', async () => {
    const { service, store } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 'Ovens', body: 'Which?' });
    const first = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'Deck oven' });
    const answer = await service.reply(as(MEMBER), GROUP, started.id, {
      body: 'Why?',
      parentReplyId: first.id,
    });

    expect(answer.parentReplyId).toBe(first.id);
    expect(
      (
        await rejection(
          service.reply(as(SECOND_MEMBER), GROUP, started.id, {
            body: 'x',
            parentReplyId: answer.id,
          }),
        )
      ).reason,
    ).toBe('invalid');
    expect(store.discussions.get(started.id)?.replyCount).toBe(2);
    expect(
      (await service.replies(null, GROUP, started.id, {})).items.map((reply) => reply.body),
    ).toEqual(['Deck oven', 'Why?']);
  });

  it('tombstones a deleted reply that has answers and recounts, and deletes one without', async () => {
    const { service, store } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 'Flour', body: 'Brands?' });
    const first = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'A' });
    await service.reply(as(MEMBER), GROUP, started.id, { body: 'B', parentReplyId: first.id });
    const lonely = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'C' });

    await service.deleteReply(as(SECOND_MEMBER), GROUP, first.id);
    await service.deleteReply(as(SECOND_MEMBER), GROUP, lonely.id);

    expect(store.replyRows.get(first.id)).toMatchObject({ status: 'deleted', body: null });
    expect(store.replyRows.has(lonely.id)).toBe(false);
    expect(store.discussions.get(started.id)?.replyCount).toBe(1);
  });

  it('tombstones a discussion with replies when its author deletes it', async () => {
    const { service, store } = build();
    const withReplies = await service.create(as(MEMBER), GROUP, { title: 'A', body: 'a' });
    await service.reply(as(SECOND_MEMBER), GROUP, withReplies.id, { body: 'r' });
    const without = await service.create(as(MEMBER), GROUP, { title: 'B', body: 'b' });

    await service.delete(as(MEMBER), GROUP, withReplies.id);
    await service.delete(as(MEMBER), GROUP, without.id);

    expect(store.discussions.get(withReplies.id)).toMatchObject({
      status: 'deleted',
      title: null,
      body: null,
    });
    expect(store.discussions.has(without.id)).toBe(false);
  });

  it('sorts the board by activity by default and by the reader’s choice otherwise', async () => {
    const { service } = build();
    const older = await service.create(as(MEMBER), GROUP, { title: 'older', body: 'x' });
    const newer = await service.create(as(MEMBER), GROUP, { title: 'newer', body: 'x' });
    await service.reply(as(SECOND_MEMBER), GROUP, older.id, { body: 'bump' });
    await service.like(as(SECOND_MEMBER), GROUP, { kind: 'discussion', id: newer.id }, true);

    const byActivity = await service.board(null, GROUP, {});
    expect(byActivity.sort).toBe('activity');
    expect(byActivity.items.map((item) => item.title)).toEqual(['older', 'newer']);
    expect(
      (await service.board(null, GROUP, { sort: 'newest' })).items.map((item) => item.title),
    ).toEqual(['newer', 'older']);
    expect(
      (await service.board(null, GROUP, { sort: 'top' })).items.map((item) => item.title),
    ).toEqual(['newer', 'older']);
  });
});

describe('following and notifications', () => {
  it('follows what you start or reply to, and tells followers but the replier', async () => {
    const { service, notifications } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 'Meetup', body: 'When?' });
    expect((await service.get(as(MEMBER), GROUP, started.id)).followedByViewer).toBe(true);

    await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'Friday' });
    await service.reply(as(MEMBER), GROUP, started.id, { body: 'Great' });

    const discussionTriggers = notifications.trigger.mock.calls
      .map(([trigger]) => trigger as { templateKey: string; recipients: { userId: string }[] })
      .filter((trigger) => trigger.templateKey === 'reviews_content.discussion');
    expect(
      discussionTriggers.map((trigger) => trigger.recipients.map((recipient) => recipient.userId)),
    ).toEqual([[MEMBER], [SECOND_MEMBER]]);

    await service.follow(as(SECOND_MEMBER), GROUP, started.id, false);
    notifications.trigger.mockClear();
    await service.reply(as(MEMBER), GROUP, started.id, { body: 'Anyone?' });
    expect(notifications.trigger).not.toHaveBeenCalled();
  });
});

describe('reports and Trust & Safety', () => {
  it('files a reply with trust as a discussion and queues it for the moderators', async () => {
    const { service, trust } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 'x', body: 'y' });
    const reply = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'rude' });

    await service.report(
      as(MEMBER),
      GROUP,
      { kind: 'reply', id: reply.id },
      { reason: 'harassment' },
      {},
    );
    expect(trust.file).toHaveBeenCalledWith(
      MEMBER,
      { entityType: 'discussion', entityId: reply.id, reason: 'harassment' },
      {},
    );
    const queue = await service.openReports(as(ORGANIZER), GROUP);
    expect(queue).toEqual([
      expect.objectContaining({ discussionId: started.id, replyId: reply.id, caseId: CASE }),
    ]);
    expect((await rejection(service.openReports(as(MEMBER), GROUP))).reason).toBe('not_member');
    expect(
      (
        await rejection(
          service.report(
            as(SECOND_MEMBER),
            GROUP,
            { kind: 'reply', id: reply.id },
            { reason: 'x' },
            {},
          ),
        )
      ).reason,
    ).toBe('invalid');
  });

  it('applies trust.action remove_content to a reply or a discussion, idempotently', async () => {
    const { service, store } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 'x', body: 'y' });
    const reply = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'z' });
    const listener = new DiscussionEnforcementListener(service);

    for (const id of [reply.id, reply.id, started.id]) {
      await listener.handle({
        payload: {
          action: 'remove_content',
          targetType: 'discussion',
          targetId: id,
          actorId: ORGANIZER,
          reason: 'hate',
        },
      } as never);
    }

    expect(store.replyRows.get(reply.id)).toMatchObject({
      status: 'removed',
      removalReason: 'hate',
    });
    expect(store.discussions.get(started.id)).toMatchObject({ status: 'removed', replyCount: 0 });
  });
});
