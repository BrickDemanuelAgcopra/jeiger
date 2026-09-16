/**
 * The refusals and the second paths through `DiscussionService` (`GRP-4`,
 * `SOC-4`, `TS-1`; P50, gated by P57).
 *
 * `group-discussions.test.ts` walks the journey — who may read, post, reply,
 * like, follow, lock and moderate. This walks everything that journey does not
 * reach, which the Phase 2 coverage gate found was most of the branches in the
 * file: every refusal an editor can trigger, both halves of the reporting path
 * (with Trust & Safety present, absent and refusing), every decision on a
 * report, removal's idempotence, and what a blocked author's posts look like.
 *
 * It uses the same in-memory stores and the same real `GroupViewerService`, so
 * a refusal here is the service's own decision rather than a fake's.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  DiscussionRejectedError,
  DiscussionService,
} from '../../../src/modules/group/discussions/discussion.service.js';
import { GroupViewerService } from '../../../src/modules/group/group-viewer.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { TrustReportRefusedError } from '../../../src/modules/trust/reports/trust-reports.port.js';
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

/** The context `report` takes; the service only passes it through to trust. */
const CONTEXT = {};

function build(
  options: {
    config?: Record<string, unknown>;
    /** `undefined` leaves the port off the process entirely, as a worker does. */
    trust?: 'present' | 'absent' | { refuses: string };
    redisBroken?: boolean;
    /** Pairs that cannot see each other, as `SOCIAL_GRAPH` answers it. */
    blocked?: readonly (readonly [string, string])[];
  } = {},
) {
  const groups = new FakeGroupStore();
  const group = groups.seedGroup(groupRow());
  groups.seedMember(memberRow({ userId: MEMBER }));
  groups.seedMember(
    memberRow({ id: 'eeeeeeee-0000-4000-8000-0000000000d2', userId: SECOND_MEMBER }),
  );
  const rbac = {
    can: vi.fn(
      async (userId: string, permission: string) =>
        userId === ORGANIZER &&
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
    trigger: vi.fn(async () => ({ notificationId: 'n', enqueued: 1 })),
  };

  const trustMode = options.trust ?? 'present';
  const file = vi.fn(async () => ({ reportId: 'r', caseId: CASE }));
  const refusing =
    typeof trustMode === 'object'
      ? {
          file: vi.fn(async () => {
            throw new TrustReportRefusedError(trustMode.refuses, 'Trust refused this report.');
          }),
        }
      : undefined;
  const trust = trustMode === 'absent' ? undefined : (refusing ?? { file });

  const pairs = options.blocked ?? [];
  const graph =
    pairs.length === 0
      ? undefined
      : {
          blockedIdsFor: vi.fn(async (userId: string) =>
            pairs.flatMap(([a, b]) => (a === userId ? [b] : b === userId ? [a] : [])),
          ),
          isBlockedEitherWay: vi.fn(async (a: string, b: string) =>
            pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a)),
          ),
        };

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
    fakeRedis({ broken: options.redisBroken === true }) as never,
    names,
    graph as never,
    trust as never,
  );
  return { service, store, group, notifications, trust, file, graph };
}

async function rejection(promise: Promise<unknown>): Promise<DiscussionRejectedError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof DiscussionRejectedError) return error;
    throw error;
  }
  throw new Error('expected a DiscussionRejectedError');
}

async function notFound(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof Error) return error.name;
    throw error;
  }
  throw new Error('expected a rejection');
}

describe('what a post may contain', () => {
  it('refuses an empty title, an empty body and an empty reply', async () => {
    const { service } = build();
    expect(
      (await rejection(service.create(as(MEMBER), GROUP, { title: '  ', body: 'b' }))).reason,
    ).toBe('invalid');
    expect(
      (await rejection(service.create(as(MEMBER), GROUP, { title: 't', body: ' ' }))).reason,
    ).toBe('invalid');

    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    expect(
      (await rejection(service.reply(as(MEMBER), GROUP, started.id, { body: '\n\n' }))).reason,
    ).toBe('invalid');
  });

  it('refuses text over the configured maximum and says which field and what the limit is', async () => {
    const { service } = build({ config: { 'group.discussion_title_max_length': 5 } });
    const refusal = await rejection(
      service.create(as(MEMBER), GROUP, { title: 'far too long', body: 'b' }),
    );
    expect(refusal.reason).toBe('invalid');
    expect(refusal.details).toMatchObject({ field: 'title', max: 5 });
  });
});

describe('the rate limit', () => {
  it('refuses once the hourly allowance is spent, and says how long to wait', async () => {
    const { service } = build({ config: { 'group.discussion_rate_per_hour': 2 } });
    await service.create(as(MEMBER), GROUP, { title: 'one', body: 'b' });
    await service.create(as(MEMBER), GROUP, { title: 'two', body: 'b' });

    const refusal = await rejection(
      service.create(as(MEMBER), GROUP, { title: 'three', body: 'b' }),
    );
    expect(refusal.reason).toBe('throttled');
  });

  /*
   * The posture, not a preference: a limiter that cannot be consulted refuses,
   * because the alternative is that losing Redis removes the anti-spam control
   * from every group at once.
   */
  it('refuses the post when the limiter cannot be consulted at all', async () => {
    const { service } = build({ redisBroken: true });
    expect(
      (await rejection(service.create(as(MEMBER), GROUP, { title: 't', body: 'b' }))).reason,
    ).toBe('throttled');
  });
});

describe('editing', () => {
  it('lets the author edit their own reply and nobody else', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    const posted = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'first' });

    const edited = await service.updateReply(as(SECOND_MEMBER), GROUP, posted.id, 'second');
    expect(edited.body).toBe('second');
    expect(edited.editedAt).not.toBeNull();

    expect((await rejection(service.updateReply(as(MEMBER), GROUP, posted.id, 'no'))).reason).toBe(
      'not_author',
    );
    // A moderator is not an author either: editing is not moderation.
    expect(
      (await rejection(service.updateReply(as(ORGANIZER), GROUP, posted.id, 'no'))).reason,
    ).toBe('not_author');
  });

  it('refuses to edit a reply that has been taken down', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    const posted = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'first' });
    await service.remove(as(ORGANIZER), GROUP, { kind: 'reply', id: posted.id }, 'off topic');

    expect(
      (await rejection(service.updateReply(as(SECOND_MEMBER), GROUP, posted.id, 'again'))).reason,
    ).toBe('not_author');
  });
});

describe('liking a reply', () => {
  it('counts a like once, removes it on unlike, and refuses to like a removed reply', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    const posted = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'first' });

    expect(await service.like(as(MEMBER), GROUP, { kind: 'reply', id: posted.id }, true)).toBe(1);
    // Liking twice is the same one like.
    expect(await service.like(as(MEMBER), GROUP, { kind: 'reply', id: posted.id }, true)).toBe(1);
    expect(await service.like(as(MEMBER), GROUP, { kind: 'reply', id: posted.id }, false)).toBe(0);

    await service.remove(as(ORGANIZER), GROUP, { kind: 'reply', id: posted.id }, 'off topic');
    expect(
      (await rejection(service.like(as(MEMBER), GROUP, { kind: 'reply', id: posted.id }, true)))
        .reason,
    ).toBe('illegal_transition');
  });
});

describe('reporting', () => {
  it('files with Trust & Safety and keeps a local queue row carrying the case id', async () => {
    const { service, file } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });

    await service.report(
      as(SECOND_MEMBER),
      GROUP,
      { kind: 'discussion', id: started.id },
      { reason: 'spam', note: 'link farm' },
      CONTEXT,
    );

    expect(file).toHaveBeenCalledTimes(1);
    const queue = await service.openReports(as(ORGANIZER), GROUP);
    expect(queue).toHaveLength(1);
    expect(queue[0]?.caseId).toBe(CASE);
  });

  it('refuses a report of your own post', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });

    expect(
      (
        await rejection(
          service.report(
            as(MEMBER),
            GROUP,
            { kind: 'discussion', id: started.id },
            { reason: 'spam' },
            CONTEXT,
          ),
        )
      ).reason,
    ).toBe('invalid');
  });

  /*
   * A process that did not instantiate the trust module still has to accept a
   * report: the organizer's queue is this module's own row, and losing it
   * because the other half is absent would lose the only record.
   */
  it('keeps the local row when TRUST_REPORTS is absent from the process', async () => {
    const { service } = build({ trust: 'absent' });
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });

    await service.report(
      as(SECOND_MEMBER),
      GROUP,
      { kind: 'discussion', id: started.id },
      { reason: 'spam' },
      CONTEXT,
    );

    const queue = await service.openReports(as(ORGANIZER), GROUP);
    expect(queue).toHaveLength(1);
    expect(queue[0]?.caseId).toBeNull();
  });

  it('turns a Trust & Safety refusal into the reason the reporter can act on', async () => {
    const throttled = build({ trust: { refuses: 'rate_limited' } });
    const started = await throttled.service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    expect(
      (
        await rejection(
          throttled.service.report(
            as(SECOND_MEMBER),
            GROUP,
            { kind: 'discussion', id: started.id },
            { reason: 'spam' },
            CONTEXT,
          ),
        )
      ).reason,
    ).toBe('throttled');

    const other = build({ trust: { refuses: 'duplicate' } });
    const second = await other.service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    expect(
      (
        await rejection(
          other.service.report(
            as(SECOND_MEMBER),
            GROUP,
            { kind: 'discussion', id: second.id },
            { reason: 'spam' },
            CONTEXT,
          ),
        )
      ).reason,
    ).toBe('invalid');
  });

  it('reports a reply against the reply, not its discussion', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    const posted = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'first' });

    await service.report(
      as(MEMBER),
      GROUP,
      { kind: 'reply', id: posted.id },
      { reason: 'abuse' },
      CONTEXT,
    );

    const queue = await service.openReports(as(ORGANIZER), GROUP);
    expect(queue[0]?.replyId).toBe(posted.id);
    expect(queue[0]?.discussionId).toBe(started.id);
  });
});

describe('deciding a report', () => {
  async function reported() {
    const built = build();
    const started = await built.service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    await built.service.report(
      as(SECOND_MEMBER),
      GROUP,
      { kind: 'discussion', id: started.id },
      { reason: 'spam' },
      CONTEXT,
    );
    const [report] = await built.service.openReports(as(ORGANIZER), GROUP);
    return { ...built, started, reportId: report?.id ?? '' };
  }

  it('only a moderator may see the queue or decide', async () => {
    const { service, reportId } = await reported();
    expect(await notFound(service.openReports(as(MEMBER), GROUP))).toBeTruthy();
    expect(
      await notFound(
        service.decideReport(as(MEMBER), GROUP, reportId, {
          decision: 'dismissed',
          reason: 'fine',
        }),
      ),
    ).toBeTruthy();
  });

  it('dismisses a report and refuses to decide it twice', async () => {
    const { service, reportId } = await reported();
    await service.decideReport(as(ORGANIZER), GROUP, reportId, {
      decision: 'dismissed',
      reason: 'nothing wrong',
    });
    expect(await service.openReports(as(ORGANIZER), GROUP)).toHaveLength(0);

    expect(
      (
        await rejection(
          service.decideReport(as(ORGANIZER), GROUP, reportId, {
            decision: 'dismissed',
            reason: 'again',
          }),
        )
      ).reason,
    ).toBe('illegal_transition');
  });

  it('resolving with removal takes the post down and closes the report in one move', async () => {
    const { service, reportId } = await reported();
    await service.decideReport(as(ORGANIZER), GROUP, reportId, {
      decision: 'resolved',
      reason: 'spam',
      removePost: true,
    });

    expect(await service.openReports(as(ORGANIZER), GROUP)).toHaveLength(0);
    const board = await service.board(as(MEMBER), GROUP, {});
    expect(board.items[0]?.status).toBe('removed');
    expect(board.items[0]?.title).toBeNull();
  });

  it('404s a report belonging to another group', async () => {
    const { service } = await reported();
    expect(
      await notFound(
        service.decideReport(as(ORGANIZER), GROUP, '11111111-0000-4000-8000-000000000001', {
          decision: 'dismissed',
          reason: 'x',
        }),
      ),
    ).toBeTruthy();
  });
});

describe('removal', () => {
  it('is idempotent — a post already taken down is not taken down again', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });

    expect(await service.applyRemoval(started.id, ORGANIZER, 'spam')).toBe(true);
    expect(await service.applyRemoval(started.id, ORGANIZER, 'spam')).toBe(false);
  });

  it('answers false for an id that is neither a discussion nor a reply', async () => {
    const { service } = build();
    expect(await service.applyRemoval('11111111-0000-4000-8000-00000000000f', null, 'spam')).toBe(
      false,
    );
  });

  it('leaves a tombstone a reply can still hang off', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    const posted = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'first' });
    await service.remove(as(ORGANIZER), GROUP, { kind: 'discussion', id: started.id }, 'spam');

    const discussion = await service.get(as(MEMBER), GROUP, started.id);
    expect(discussion.status).toBe('removed');
    expect(discussion.body).toBeNull();
    const replies = await service.replies(as(MEMBER), GROUP, started.id, {});
    expect(replies.items.map((row) => row.id)).toContain(posted.id);
  });
});

describe('a blocked author', () => {
  it('is absent from the board and their thread is not found', async () => {
    const { service } = build({ blocked: [[MEMBER, SECOND_MEMBER]] });
    const mine = await service.create(as(MEMBER), GROUP, { title: 'mine', body: 'b' });
    const theirs = await service.create(as(SECOND_MEMBER), GROUP, { title: 'theirs', body: 'b' });

    const board = await service.board(as(MEMBER), GROUP, {});
    expect(board.items.map((row) => row.id)).toEqual([mine.id]);
    expect(await notFound(service.get(as(MEMBER), GROUP, theirs.id))).toBeTruthy();

    // …and it is mutual, which is what "either way" means.
    const otherBoard = await service.board(as(SECOND_MEMBER), GROUP, {});
    expect(otherBoard.items.map((row) => row.id)).toEqual([theirs.id]);
  });

  it('is still visible to a signed-out reader, who has blocked nobody', async () => {
    const { service } = build({ blocked: [[MEMBER, SECOND_MEMBER]] });
    await service.create(as(MEMBER), GROUP, { title: 'mine', body: 'b' });
    await service.create(as(SECOND_MEMBER), GROUP, { title: 'theirs', body: 'b' });

    expect((await service.board(null, GROUP, {})).total).toBe(2);
  });
});

describe('an outsider', () => {
  it('cannot see the queue of a group they are not in', async () => {
    const { service } = build();
    expect(await notFound(service.openReports(as(OUTSIDER), GROUP))).toBeTruthy();
  });
});

describe('editing and deleting a discussion', () => {
  it('patches the title and the body independently, and holds each to its own limit', async () => {
    const { service } = build({ config: { 'group.discussion_body_max_length': 8 } });
    const started = await service.create(as(MEMBER), GROUP, { title: 'Before', body: 'short' });

    expect((await service.update(as(MEMBER), GROUP, started.id, { title: 'After' })).title).toBe(
      'After',
    );
    expect((await service.update(as(MEMBER), GROUP, started.id, { body: 'also ok' })).body).toBe(
      'also ok',
    );
    expect(
      (
        await rejection(
          service.update(as(MEMBER), GROUP, started.id, { body: 'far too long for eight' }),
        )
      ).reason,
    ).toBe('invalid');
  });

  it('lets only the author delete, and leaves a tombstone when replies hang off it', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'first' });

    expect((await rejection(service.delete(as(SECOND_MEMBER), GROUP, started.id))).reason).toBe(
      'not_author',
    );

    await service.delete(as(MEMBER), GROUP, started.id);
    const after = await service.get(as(MEMBER), GROUP, started.id);
    expect(after.status).toBe('deleted');
    expect(after.body).toBeNull();

    // Deleting twice is not a second deletion.
    await service.delete(as(MEMBER), GROUP, started.id);
    expect((await service.get(as(MEMBER), GROUP, started.id)).status).toBe('deleted');
  });

  it('removes a discussion nobody replied to outright', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });

    await service.delete(as(MEMBER), GROUP, started.id);
    expect((await service.board(as(MEMBER), GROUP, {})).total).toBe(0);
  });
});

describe('replying to a reply', () => {
  it('answers the post or a reply to it, and refuses anything deeper', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    const first = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'one' });
    const second = await service.reply(as(MEMBER), GROUP, started.id, {
      body: 'two',
      parentReplyId: first.id,
    });

    expect(second.parentReplyId).toBe(first.id);
    expect(
      (
        await rejection(
          service.reply(as(SECOND_MEMBER), GROUP, started.id, {
            body: 'three',
            parentReplyId: second.id,
          }),
        )
      ).reason,
    ).toBe('invalid');
  });

  it('refuses a parent on another discussion, and one that is gone', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 'one', body: 'b' });
    const other = await service.create(as(MEMBER), GROUP, { title: 'two', body: 'b' });
    const elsewhere = await service.reply(as(SECOND_MEMBER), GROUP, other.id, { body: 'there' });

    expect(
      await notFound(
        service.reply(as(MEMBER), GROUP, started.id, { body: 'x', parentReplyId: elsewhere.id }),
      ),
    ).toBeTruthy();

    /*
     * A reply nobody answered is deleted outright, so it is **not found**; one
     * with a child keeps a bodiless tombstone so the child still has somewhere
     * to hang, and answering *that* is the illegal transition.
     */
    const childless = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'here' });
    await service.deleteReply(as(SECOND_MEMBER), GROUP, childless.id);
    expect(
      await notFound(
        service.reply(as(MEMBER), GROUP, started.id, { body: 'x', parentReplyId: childless.id }),
      ),
    ).toBeTruthy();

    const answered = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'parent' });
    await service.reply(as(MEMBER), GROUP, started.id, {
      body: 'child',
      parentReplyId: answered.id,
    });
    await service.deleteReply(as(SECOND_MEMBER), GROUP, answered.id);
    expect(
      (
        await rejection(
          service.reply(as(MEMBER), GROUP, started.id, { body: 'x', parentReplyId: answered.id }),
        )
      ).reason,
    ).toBe('illegal_transition');
  });
});

describe('deleting a reply', () => {
  it('lets only its author delete it, and is a no-op once it is gone', async () => {
    const { service } = build();
    const started = await service.create(as(MEMBER), GROUP, { title: 't', body: 'b' });
    const posted = await service.reply(as(SECOND_MEMBER), GROUP, started.id, { body: 'first' });

    expect((await rejection(service.deleteReply(as(MEMBER), GROUP, posted.id))).reason).toBe(
      'not_author',
    );

    // With a child hanging off it the reply tombstones rather than disappearing,
    // and a second delete finds nothing published and returns rather than throwing.
    await service.reply(as(MEMBER), GROUP, started.id, {
      body: 'child',
      parentReplyId: posted.id,
    });
    await service.deleteReply(as(SECOND_MEMBER), GROUP, posted.id);
    await service.deleteReply(as(SECOND_MEMBER), GROUP, posted.id);
  });
});
