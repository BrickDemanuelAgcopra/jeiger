/**
 * `GroupMembershipService` corners `group-membership.test.ts` leaves open: the
 * plain reads, a question limit of one, leaving without a membership, a status
 * change to the status already held, a reinstatement that stamps a join date,
 * clearing a custom title, a row that vanished under a write, a photo check
 * that failed with a non-`Error`, a join request with nobody to tell, and a
 * notification that failed — none of which undo the membership.
 */

import { describe, expect, it, vi } from 'vitest';

import {
  GroupMembershipService,
  type MembershipRejectedError,
} from '../../../src/modules/group/membership/group-membership.service.js';
import {
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  fakeEvents,
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  memberRow,
  ORGANIZER,
} from './support/group-fakes.js';

interface Options {
  readonly config?: Record<string, unknown>;
  readonly photos?: () => Promise<number>;
  readonly assignments?: { id: string; userId: string; role: string }[];
  readonly trigger?: () => Promise<unknown>;
}

function build(store: FakeGroupStore, options: Options = {}) {
  const events = fakeEvents();
  const notifications = {
    trigger: vi.fn(options.trigger ?? (async () => ({ notificationId: 'n', enqueued: 1 }))),
  };
  const rbac = {
    assignmentsAt: vi.fn(
      async () =>
        options.assignments ?? [
          { id: 'g1', userId: ORGANIZER, role: 'group.primary_organizer' },
          { id: 'g2', userId: MEMBER, role: 'group.event_host' },
        ],
    ),
  };
  const names = {
    displayNamesOf: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, 'N']))),
  };
  const service = new GroupMembershipService(
    fakeDataSource(),
    store as never,
    {
      get: async (id: string) => {
        const row = await store.findById(id);
        if (row === undefined) throw new Error(`no group ${id}`);
        return row;
      },
      configContext: async () => ({}),
    } as never,
    fakeConfig(options.config) as never,
    rbac as never,
    fakeAudit() as never,
    events as never,
    notifications as never,
    { countFor: vi.fn(options.photos ?? (async () => 1)) } as never,
    names as never,
  );
  return { service, events, notifications, names, rbac };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as MembershipRejectedError).reason;
  }
  throw new Error('expected a rejection');
}

describe('reads', () => {
  it('passes questions, pages, memberships and roles through', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow());
    const { service } = build(store);

    expect(await service.questions(GROUP)).toEqual([]);
    expect((await service.list(GROUP, undefined, 10, 0)).total).toBe(1);
    expect((await service.list(GROUP, ['pending'], 10, 0)).total).toBe(0);
    expect((await service.membershipOf(GROUP, MEMBER))?.userId).toBe(MEMBER);
    expect(await service.rolesAt(GROUP, MEMBER)).toEqual(['group.event_host']);
  });

  it('names nobody without a lookup, and each person once', async () => {
    const { service, names } = build(new FakeGroupStore());
    expect((await service.namesOf([])).size).toBe(0);
    expect(names.displayNamesOf).not.toHaveBeenCalled();
    await service.namesOf([MEMBER, MEMBER]);
    expect(names.displayNamesOf).toHaveBeenCalledWith([MEMBER]);
  });
});

describe('writes', () => {
  it('words a limit of one question in the singular', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store, { config: { 'group.membership_questions_max': 1 } });
    await expect(
      service.setQuestions(
        GROUP,
        [
          { prompt: 'a', required: false },
          { prompt: 'b', required: false },
        ],
        ORGANIZER,
      ),
    ).rejects.toThrow('A group may ask at most 1 membership question.');
  });

  it('refuses to let a non-member leave, and keeps a ban through a leave', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);
    expect(await reasonOf(() => service.leave(GROUP, MEMBER))).toBe('not_found');

    store.seedMember(memberRow({ status: 'banned' }));
    expect((await service.leave(GROUP, MEMBER)).status).toBe('banned');
  });

  it('does nothing when the status is already what was asked, and refuses a stranger', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'banned' }));
    const { service, events } = build(store);

    expect((await service.setMemberStatus(GROUP, MEMBER, 'banned', ORGANIZER, null)).status).toBe(
      'banned',
    );
    expect(events.updated).not.toHaveBeenCalled();
    expect(
      await reasonOf(() => service.setMemberStatus(GROUP, ORGANIZER, 'removed', ORGANIZER, null)),
    ).toBe('not_found');
  });

  it('stamps a join date on reinstating somebody who never had one', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'removed', joinedAt: null }));
    const { service } = build(store);

    const reinstated = await service.setMemberStatus(GROUP, MEMBER, 'active', ORGANIZER, 'ok');
    expect(reinstated.status).toBe('active');
    expect(reinstated.joinedAt).toBeInstanceOf(Date);
  });

  it('clears a custom title, and is not found when the row vanished', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ customTitle: 'Host' }));
    const { service } = build(store);

    expect((await service.setCustomTitle(GROUP, MEMBER, null, ORGANIZER)).customTitle).toBeNull();
    expect(await reasonOf(() => service.setCustomTitle(GROUP, MEMBER, '  ', ORGANIZER))).toBe(
      'invalid',
    );

    store.updateMember = async () => undefined;
    expect(await reasonOf(() => service.setCustomTitle(GROUP, MEMBER, 'Host', ORGANIZER))).toBe(
      'not_found',
    );
  });
});

describe('joining', () => {
  it('refuses when the photo check fails with something that is not an Error', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ photoRequired: true }));
    const { service } = build(store, {
      photos: async () => {
        throw 'media down';
      },
    });
    expect(await reasonOf(() => service.join(GROUP, MEMBER, {}))).toBe('photo_required');
  });

  it('files a request with nobody to tell, and one whose notification failed', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const quiet = build(store, { assignments: [] });
    expect((await quiet.service.join(GROUP, MEMBER, {})).status).toBe('pending');
    expect(quiet.notifications.trigger).not.toHaveBeenCalled();

    const other = new FakeGroupStore();
    other.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const failing = build(other, {
      trigger: async () => {
        throw 'queue down';
      },
    });
    expect((await failing.service.join(GROUP, MEMBER, {})).status).toBe('pending');
  });

  it('approves even when the approval notice cannot be sent', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'pending', joinedAt: null }));
    const { service } = build(store, {
      trigger: async () => {
        throw new Error('queue down');
      },
    });
    expect((await service.decide(GROUP, MEMBER, true, ORGANIZER, null)).status).toBe('active');
  });
});
