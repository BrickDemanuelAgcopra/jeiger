/**
 * The three discussion controllers — what each route hands the service, and how
 * a `DiscussionRejectedError` leaves as HTTP.
 *
 * The rules live in `DiscussionService` (covered by `group-discussions.test.ts`);
 * the controllers' job is argument shaping — `request.user ?? null` on the
 * public reads, optional fields dropped rather than sent as `undefined`, the
 * post kind a route implies, the region from `request.geo` — and the mapping in
 * `translateGroupError`.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { describe, expect, it } from 'vitest';

import {
  GroupDiscussionRepliesController,
  GroupDiscussionReportsController,
  GroupDiscussionsController,
} from '../../../src/modules/group/discussions/discussions.controller.js';
import { DiscussionRejectedError } from '../../../src/modules/group/discussions/discussion.service.js';
import type { Principal } from '../../../src/modules/identity/identity.types.js';
import { GROUP, MEMBER } from './support/group-fakes.js';

const POST = 'eeeeeeee-0000-4000-8000-000000000001';
const REPLY = 'eeeeeeee-0000-4000-8000-000000000002';
const principal = { id: MEMBER } as Principal;

interface Call {
  readonly method: string;
  readonly args: unknown[];
}

/** A `DiscussionService` that records each call and answers from a script. */
function fakeService(answers: Record<string, unknown> = {}) {
  const calls: Call[] = [];
  const service = new Proxy(
    {},
    {
      get:
        (_target, method: string) =>
        async (...args: unknown[]) => {
          calls.push({ method, args });
          const answer = answers[method];
          if (answer instanceof Error) throw answer;
          return answer ?? { ok: method };
        },
    },
  );
  return { calls, service: service as never };
}

describe('the board and its posts', () => {
  it('passes an anonymous reader as null and a signed-in one as themselves', async () => {
    const { calls, service } = fakeService();
    const controller = new GroupDiscussionsController(service);

    await controller.board({} as never, { groupId: GROUP }, { sort: 'top' } as never);
    await controller.board({ user: principal } as never, { groupId: GROUP }, {} as never);
    await controller.read({} as never, { groupId: GROUP, discussionId: POST });
    await controller.read({ user: principal } as never, { groupId: GROUP, discussionId: POST });

    expect(calls.map((call) => call.args[0])).toEqual([null, principal, null, principal]);
    expect(calls[0]?.args.slice(1)).toEqual([GROUP, { sort: 'top' }]);
    expect(calls[2]?.args.slice(1)).toEqual([GROUP, POST]);
  });

  it('creates, edits and deletes a post with only the fields the service takes', async () => {
    const { calls, service } = fakeService();
    const controller = new GroupDiscussionsController(service);

    await controller.create(principal, { groupId: GROUP }, { title: 'T', body: 'B' } as never);
    await controller.update(principal, { groupId: GROUP, discussionId: POST }, {
      title: 'U',
    } as never);
    await controller.delete(principal, { groupId: GROUP, discussionId: POST });

    expect(calls.map((call) => [call.method, call.args.slice(1)])).toEqual([
      ['create', [GROUP, { title: 'T', body: 'B' }]],
      ['update', [GROUP, POST, { title: 'U' }]],
      ['delete', [GROUP, POST]],
    ]);
  });

  it('pages replies, forwarding only the paging it was given', async () => {
    const { calls, service } = fakeService();
    const controller = new GroupDiscussionsController(service);
    const params = { groupId: GROUP, discussionId: POST };

    await controller.replies({} as never, params, {} as never);
    await controller.replies({ user: principal } as never, params, {
      limit: 5,
      offset: 10,
    } as never);

    expect(calls[0]?.args).toEqual([null, GROUP, POST, {}]);
    expect(calls[1]?.args).toEqual([principal, GROUP, POST, { limit: 5, offset: 10 }]);
  });

  it('replies at the top or under a reply', async () => {
    const { calls, service } = fakeService();
    const controller = new GroupDiscussionsController(service);
    const params = { groupId: GROUP, discussionId: POST };

    await controller.reply(principal, params, { body: 'hi' } as never);
    await controller.reply(principal, params, { body: 'hi', parentReplyId: REPLY } as never);

    expect(calls.map((call) => call.args[3])).toEqual([
      { body: 'hi' },
      { body: 'hi', parentReplyId: REPLY },
    ]);
  });

  it('likes and unlikes a post and answers the new count', async () => {
    const { calls, service } = fakeService({ like: 3 });
    const controller = new GroupDiscussionsController(service);
    const params = { groupId: GROUP, discussionId: POST };

    expect(await controller.like(principal, params)).toEqual({ likeCount: 3 });
    expect(await controller.unlike(principal, params)).toEqual({ likeCount: 3 });
    expect(calls.map((call) => call.args.slice(2))).toEqual([
      [{ kind: 'discussion', id: POST }, true],
      [{ kind: 'discussion', id: POST }, false],
    ]);
  });

  it('follows, unfollows, locks, unlocks and removes', async () => {
    const { calls, service } = fakeService();
    const controller = new GroupDiscussionsController(service);
    const params = { groupId: GROUP, discussionId: POST };

    await controller.follow(principal, params);
    await controller.unfollow(principal, params);
    await controller.lock(principal, params);
    await controller.unlock(principal, params);
    await controller.remove(principal, params, { reason: 'spam' } as never);

    expect(calls.map((call) => [call.method, call.args.slice(1)])).toEqual([
      ['follow', [GROUP, POST, true]],
      ['follow', [GROUP, POST, false]],
      ['setLocked', [GROUP, POST, true]],
      ['setLocked', [GROUP, POST, false]],
      ['remove', [GROUP, { kind: 'discussion', id: POST }, 'spam']],
    ]);
  });

  it('reports a post with the region the edge established, and the note only when given', async () => {
    const { calls, service } = fakeService();
    const controller = new GroupDiscussionsController(service);
    const params = { groupId: GROUP, discussionId: POST };

    await controller.report(principal, { geo: { country: 'GB' } }, params, {
      reason: 'spam',
    } as never);
    await controller.report(principal, {}, params, { reason: 'spam', note: 'why' } as never);

    expect(calls[0]?.args.slice(2)).toEqual([
      { kind: 'discussion', id: POST },
      { reason: 'spam' },
      { region: 'GB' },
    ]);
    expect(calls[1]?.args.slice(3)).toEqual([{ reason: 'spam', note: 'why' }, {}]);
  });
});

describe('replies', () => {
  it('routes every reply action as a reply', async () => {
    const { calls, service } = fakeService({ like: 1 });
    const controller = new GroupDiscussionRepliesController(service);
    const params = { groupId: GROUP, replyId: REPLY };

    await controller.update(principal, params, { body: 'b' } as never);
    await controller.delete(principal, params);
    expect(await controller.like(principal, params)).toEqual({ likeCount: 1 });
    expect(await controller.unlike(principal, params)).toEqual({ likeCount: 1 });
    await controller.report(principal, {}, params, { reason: 'spam' } as never);
    await controller.report(principal, { geo: {} }, params, {
      reason: 'spam',
      note: 'n',
    } as never);
    await controller.remove(principal, params, { reason: 'r' } as never);

    expect(calls.map((call) => [call.method, call.args.slice(1)])).toEqual([
      ['updateReply', [GROUP, REPLY, 'b']],
      ['deleteReply', [GROUP, REPLY]],
      ['like', [GROUP, { kind: 'reply', id: REPLY }, true]],
      ['like', [GROUP, { kind: 'reply', id: REPLY }, false]],
      ['report', [GROUP, { kind: 'reply', id: REPLY }, { reason: 'spam' }, {}]],
      ['report', [GROUP, { kind: 'reply', id: REPLY }, { reason: 'spam', note: 'n' }, {}]],
      ['remove', [GROUP, { kind: 'reply', id: REPLY }, 'r']],
    ]);
  });
});

describe('the moderation queue', () => {
  it('lists open reports with ISO timestamps', async () => {
    const createdAt = new Date('2026-09-01T10:00:00.000Z');
    const { service } = fakeService({
      openReports: [
        {
          id: 'r',
          discussionId: POST,
          replyId: null,
          reason: 'spam',
          note: null,
          status: 'open',
          createdAt,
          extra: 'not on the wire',
        },
      ],
    });
    const controller = new GroupDiscussionReportsController(service);

    expect(await controller.list(principal, { groupId: GROUP })).toEqual({
      items: [
        {
          id: 'r',
          discussionId: POST,
          replyId: null,
          reason: 'spam',
          note: null,
          status: 'open',
          createdAt: '2026-09-01T10:00:00.000Z',
        },
      ],
    });
  });

  it('decides a report, forwarding removePost only when given', async () => {
    const { calls, service } = fakeService();
    const controller = new GroupDiscussionReportsController(service);
    const params = { groupId: GROUP, reportId: 'r' };

    await controller.decide(principal, params, { decision: 'dismissed', reason: 'ok' } as never);
    await controller.decide(principal, params, {
      decision: 'resolved',
      reason: 'gone',
      removePost: true,
    } as never);

    expect(calls.map((call) => call.args[3])).toEqual([
      { decision: 'dismissed', reason: 'ok' },
      { decision: 'resolved', reason: 'gone', removePost: true },
    ]);
  });
});

describe('refusals', () => {
  it.each([
    ['not_found', NotFoundException, 404],
    ['not_member', ForbiddenException, 403],
    ['not_author', ForbiddenException, 403],
    ['disabled', ForbiddenException, 403],
    ['locked', ConflictException, 409],
    ['illegal_transition', ConflictException, 409],
    ['throttled', HttpException, 429],
    ['invalid', BadRequestException, 400],
  ] as const)('maps %s to %i', async (reason, type, status) => {
    const { service } = fakeService({
      board: new DiscussionRejectedError(reason as never, 'No.', { retryAfter: 5 }),
    });
    const controller = new GroupDiscussionsController(service);

    const failure = await controller
      .board({} as never, { groupId: GROUP }, {} as never)
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(type);
    expect((failure as HttpException).getStatus()).toBe(status);
  });

  it('passes an unrelated error through', async () => {
    const boom = new Error('boom');
    const { service } = fakeService({ deleteReply: boom });
    const controller = new GroupDiscussionRepliesController(service);
    await expect(controller.delete(principal, { groupId: GROUP, replyId: REPLY })).rejects.toBe(
      boom,
    );
  });
});
