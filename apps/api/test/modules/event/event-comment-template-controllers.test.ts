/**
 * The event comment and template controllers: what each forwards (the
 * signed-in principal or `null` on a public read, the path's ids, only the
 * optional body fields that were sent) and the report projection the
 * organizer's queue reads.
 */

import { describe, expect, it } from 'vitest';

import {
  EventCommentController,
  EventCommentReportsController,
  EventCommentsController,
} from '../../../src/modules/event/comments/event-comments.controller.js';
import { MeEventTemplatesController } from '../../../src/modules/event/templates/me-event-templates.controller.js';

import { stub } from '../rsvp/support/stub.js';

const EVENT = 'eeeeeeee-0000-4000-8000-00000000c301';
const USER = 'aaaaaaaa-0000-4000-8000-00000000c301';
const NOW = new Date('2026-09-20T12:00:00.000Z');
const principal = { id: USER } as never;

describe('EventCommentsController', () => {
  it('lists as the viewer or nobody, creates with or without a parent, and projects reports', async () => {
    const comments = stub({
      openReports: [
        {
          id: 'r1',
          commentId: 'c1',
          reason: 'spam',
          note: null,
          status: 'open',
          createdAt: NOW,
        },
      ],
    });
    const controller = new EventCommentsController(comments as never);
    await controller.list({ user: principal } as never, { eventId: EVENT }, {} as never);
    await controller.list({} as never, { eventId: EVENT }, {} as never);
    expect(comments['list']?.mock.calls.map((c) => c[0])).toEqual([principal, null]);

    await controller.create(principal, { eventId: EVENT }, { body: 'Hi' } as never);
    await controller.create(principal, { eventId: EVENT }, { body: 'Re', parentId: 'c1' } as never);
    expect(comments['create']?.mock.calls.map((c) => c[2])).toEqual([
      { body: 'Hi' },
      { body: 'Re', parentId: 'c1' },
    ]);

    expect(await controller.reports(principal, { eventId: EVENT })).toEqual({
      items: [
        {
          id: 'r1',
          postId: 'c1',
          reason: 'spam',
          note: null,
          status: 'open',
          createdAt: NOW.toISOString(),
        },
      ],
    });
  });
});

describe('EventCommentController', () => {
  it('forwards replies, edits, deletes, likes, reports and removals', async () => {
    const comments = stub({ like: 3, unlike: 2 });
    const controller = new EventCommentController(comments as never);
    const params = { commentId: 'c1' };
    await controller.replies({} as never, params, {} as never);
    await controller.replies({ user: principal } as never, params, {} as never);
    expect(comments['replies']?.mock.calls.map((c) => c[0])).toEqual([null, principal]);
    await controller.update(principal, params, { body: 'Edited' } as never);
    await controller.delete(principal, params);
    expect(await controller.like(principal, params)).toEqual({ likeCount: 3 });
    expect(await controller.unlike(principal, params)).toEqual({ likeCount: 2 });

    await controller.report(principal, {} as never, params, { reason: 'spam' } as never);
    await controller.report(principal, {} as never, params, {
      reason: 'other',
      note: 'Rude',
    } as never);
    expect(comments['report']?.mock.calls.map((c) => c[2])).toEqual([
      { reason: 'spam' },
      { reason: 'other', note: 'Rude' },
    ]);
    await controller.remove(principal, params, { reason: 'off topic' } as never);
    expect(comments['remove']).toHaveBeenCalledWith(principal, 'c1', 'off topic');
  });
});

describe('EventCommentReportsController', () => {
  it('passes removePost only when it was sent', async () => {
    const comments = stub();
    const controller = new EventCommentReportsController(comments as never);
    await controller.decide(principal, { reportId: 'r1' }, {
      decision: 'dismissed',
      reason: 'fine',
    } as never);
    await controller.decide(principal, { reportId: 'r1' }, {
      decision: 'upheld',
      reason: 'spam',
      removePost: true,
    } as never);
    expect(comments['decideReport']?.mock.calls.map((c) => c[2])).toEqual([
      { decision: 'dismissed', reason: 'fine' },
      { decision: 'upheld', reason: 'spam', removePost: true },
    ]);
  });
});

describe('MeEventTemplatesController', () => {
  it('pages, reads, creates, saves and deletes with only the fields sent', async () => {
    const templates = stub();
    const controller = new MeEventTemplatesController(templates as never, stub() as never);
    await controller.list(principal, {} as never);
    await controller.list(principal, { limit: 5, offset: 10 } as never);
    expect(templates['list']?.mock.calls).toEqual([
      [USER, { limit: 25, offset: 0 }],
      [USER, { limit: 5, offset: 10 }],
    ]);
    await controller.read(principal, { templateId: 't' });
    await controller.create(principal, { name: 'Quiz', producesType: 'meetup' } as never);
    await controller.create(principal, {
      name: 'Quiz',
      producesType: 'meetup',
      content: { title: 'Pub quiz' },
    } as never);
    expect(templates['create']?.mock.calls.map((c) => c[1])).toEqual([
      { name: 'Quiz', producesType: 'meetup' },
      { name: 'Quiz', producesType: 'meetup', content: { title: 'Pub quiz' } },
    ]);
    await controller.save(principal, { templateId: 't' }, {} as never);
    await controller.save(principal, { templateId: 't' }, {
      name: 'New',
      content: { title: 'x' },
    } as never);
    expect(templates['save']?.mock.calls.map((c) => c[2])).toEqual([
      {},
      { name: 'New', content: { title: 'x' } },
    ]);
    await controller.remove(principal, { templateId: 't' });
    expect(templates['delete']).toHaveBeenCalledWith(USER, 't');
  });
});
