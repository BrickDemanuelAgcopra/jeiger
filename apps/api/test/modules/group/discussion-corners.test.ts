/**
 * `DiscussionService` corners the two larger discussion suites leave open:
 * Trust & Safety refusing a report (rate-limited → `throttled`, anything else →
 * `invalid`, a foreign failure passed through), a like the author makes on their
 * own post (no notification), a like on a reply (the link names the reply), a
 * notification that fails with something that is not an `Error`, a nameless
 * actor ("Someone"), and a reply or post looked up under the wrong group.
 */

import { describe, expect, it, vi } from 'vitest';

import { DiscussionService } from '../../../src/modules/group/discussions/discussion.service.js';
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
  OTHER_GROUP,
} from './support/group-fakes.js';

const SECOND = 'aaaaaaaa-0000-4000-8000-0000000000d2';
const as = (id: string): Principal => ({ id, userType: 'consumer' }) as Principal;

function build(options: { trust?: { file: ReturnType<typeof vi.fn> }; names?: boolean } = {}) {
  const groups = new FakeGroupStore();
  groups.seedGroup(groupRow());
  groups.seedGroup(groupRow({ id: OTHER_GROUP, slug: 'other' }));
  groups.seedMember(memberRow({ userId: MEMBER }));
  groups.seedMember(memberRow({ id: 'eeeeeeee-0000-4000-8000-0000000000d2', userId: SECOND }));
  groups.seedMember(
    memberRow({ id: 'eeeeeeee-0000-4000-8000-0000000000d3', userId: MEMBER, groupId: OTHER_GROUP }),
  );
  const rbac = { can: vi.fn(async (userId: string) => userId === ORGANIZER) };
  const groupService = {
    findByIdOrSlug: async (id: string) => groups.findById(id),
    configContext: async () => ({}),
  };
  const viewer = new GroupViewerService(groupService as never, groups as never, rbac as never);
  const store = new FakeDiscussionStore();
  const notifications = {
    trigger: vi.fn(async (_trigger: unknown) => ({ notificationId: 'n', enqueued: 1 })),
  };
  const names = {
    displayNamesOf: vi.fn(async (ids: readonly string[]) =>
      options.names === false ? new Map<string, string>() : new Map(ids.map((id) => [id, 'Ada'])),
    ),
  };
  const service = new DiscussionService(
    store as never,
    viewer,
    groupService as never,
    rbac as never,
    catalogueConfig() as never,
    notifications as never,
    fakeRedis() as never,
    names,
    undefined,
    options.trust as never,
  );
  return { service, store, notifications };
}

describe('reporting through Trust & Safety', () => {
  it.each([
    ['rate_limited', 'throttled'],
    ['duplicate', 'invalid'],
  ])('maps a %s refusal to %s', async (trustReason, reason) => {
    const trust = {
      file: vi.fn(async () => {
        throw new TrustReportRefusedError(trustReason, 'No.');
      }),
    };
    const { service, store } = build({ trust });
    const post = await service.create(as(MEMBER), GROUP, { title: 'T', body: 'B' });

    await expect(
      service.report(
        as(SECOND),
        GROUP,
        { kind: 'discussion', id: post.id },
        { reason: 'spam' },
        {},
      ),
    ).rejects.toMatchObject({ reason, details: { reason: trustReason } });
    expect(await store.openReports(GROUP)).toHaveLength(0);
  });

  it('passes any other failure through', async () => {
    const boom = new Error('trust down');
    const trust = {
      file: vi.fn(async () => {
        throw boom;
      }),
    };
    const { service } = build({ trust });
    const post = await service.create(as(MEMBER), GROUP, { title: 'T', body: 'B' });
    await expect(
      service.report(as(SECOND), GROUP, { kind: 'discussion', id: post.id }, { reason: 'x' }, {}),
    ).rejects.toBe(boom);
  });

  it('files a reply report with its note, keyed by the reply', async () => {
    const trust = { file: vi.fn(async () => ({ reportId: 'r', caseId: 'c' })) };
    const { service } = build({ trust });
    const post = await service.create(as(MEMBER), GROUP, { title: 'T', body: 'B' });
    const reply = await service.reply(as(MEMBER), GROUP, post.id, { body: 'R' });

    await service.report(
      as(SECOND),
      GROUP,
      { kind: 'reply', id: reply.id },
      { reason: 'spam', note: 'look' },
      { region: 'GB' },
    );
    expect(trust.file).toHaveBeenCalledWith(
      SECOND,
      { entityType: 'discussion', entityId: reply.id, reason: 'spam', note: 'look' },
      { region: 'GB' },
    );
  });
});

describe('announcing likes', () => {
  it('tells nobody when authors like their own post', async () => {
    const { service, notifications } = build();
    const post = await service.create(as(MEMBER), GROUP, { title: 'T', body: 'B' });
    notifications.trigger.mockClear();

    expect(await service.like(as(MEMBER), GROUP, { kind: 'discussion', id: post.id }, true)).toBe(
      1,
    );
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('links a reply like to the reply, naming a nameless actor Someone', async () => {
    const { service, notifications } = build({ names: false });
    const post = await service.create(as(MEMBER), GROUP, { title: 'T', body: 'B' });
    const reply = await service.reply(as(MEMBER), GROUP, post.id, { body: 'R' });
    notifications.trigger.mockClear();

    await service.like(as(SECOND), GROUP, { kind: 'reply', id: reply.id }, true);
    const trigger = notifications.trigger.mock.calls[0]?.[0] as {
      variables: { actorName: string; contentUrl: string };
    };
    expect(trigger.variables.actorName).toBe('Someone');
    expect(trigger.variables.contentUrl).toContain(`?reply=${reply.id}`);

    // Taking it back announces nothing.
    notifications.trigger.mockClear();
    await service.like(as(SECOND), GROUP, { kind: 'reply', id: reply.id }, false);
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('keeps the like when the notification fails with a non-Error', async () => {
    const { service, notifications } = build();
    const post = await service.create(as(MEMBER), GROUP, { title: 'T', body: 'B' });
    notifications.trigger.mockImplementation(async () => {
      throw 'queue down';
    });
    expect(await service.like(as(SECOND), GROUP, { kind: 'discussion', id: post.id }, true)).toBe(
      1,
    );
  });
});

describe('looking things up under the wrong group', () => {
  it('404s a post or a reply read through another group', async () => {
    const { service } = build();
    const post = await service.create(as(MEMBER), GROUP, { title: 'T', body: 'B' });
    const reply = await service.reply(as(MEMBER), GROUP, post.id, { body: 'R' });

    await expect(service.get(as(MEMBER), OTHER_GROUP, post.id)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(
      service.like(as(MEMBER), OTHER_GROUP, { kind: 'reply', id: reply.id }, true),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });

  it('refuses a reply to a reply of another discussion', async () => {
    const { service } = build();
    const first = await service.create(as(MEMBER), GROUP, { title: 'A', body: 'B' });
    const second = await service.create(as(MEMBER), GROUP, { title: 'C', body: 'D' });
    const reply = await service.reply(as(MEMBER), GROUP, first.id, { body: 'R' });

    await expect(
      service.reply(as(MEMBER), GROUP, second.id, { body: 'x', parentReplyId: reply.id }),
    ).rejects.toMatchObject({ reason: 'not_found' });
  });
});
