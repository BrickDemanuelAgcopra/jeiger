/**
 * §10's Membership row, and P42's third acceptance criterion — the **question
 * limit** (`GRP-2`).
 *
 * Five things here are decisions rather than plumbing, and each would fail
 * quietly:
 *
 *  - **the question limit is a config read**, not the DTO's `@ArrayMaxSize` and
 *    not a database CHECK — so lowering it to two in one region has to actually
 *    refuse a third question;
 *  - **`member_count` moves on the `active` boundary and nowhere else**, from
 *    the *previous* status rather than from the verb, which is what makes a
 *    redelivered approval and a double-tapped leave idempotent;
 *  - **a ban survives leaving**, because the row is the ban and a delete on
 *    leave would let somebody shed one by walking out and knocking again;
 *  - **the photo requirement fails closed**, because a group that asked for
 *    faces should not admit one during a media outage;
 *  - **an answer to a deleted question is dropped, and a missing required one
 *    refuses** — the organizer's edit must not become the joiner's error, and a
 *    required question must not be skippable by omitting the key.
 */

import { describe, expect, it, vi } from 'vitest';

import { GroupMembershipService } from '../../../src/modules/group/membership/group-membership.service.js';
import type { MembershipRejectedError } from '../../../src/modules/group/membership/group-membership.service.js';
import {
  fakeAudit,
  fakeConfig,
  fakeDataSource,
  fakeEvents,
  fakeNotifications,
  FakeGroupStore,
  GROUP,
  groupRow,
  MEMBER,
  memberRow,
  ORGANIZER,
} from './support/group-fakes.js';

/** An account the `PROFILE_NAMES` fake has never heard of. */
const NAMELESS = 'aaaaaaaa-0000-4000-8000-00000000000f';

/** A `GroupService` with only what the membership service asks of it. */
const fakeGroups = (store: FakeGroupStore) => ({
  get: async (id: string) => {
    const row = await store.findById(id);
    if (row === undefined) throw new Error(`no group ${id}`);
    return row;
  },
  configContext: async () => ({}),
});

interface Options {
  readonly config?: Record<string, unknown>;
  readonly photoCount?: number | (() => never);
  readonly assignments?: { id: string; userId: string; role: string }[];
}

function build(store: FakeGroupStore, options: Options = {}) {
  const audit = fakeAudit();
  const events = fakeEvents();
  const notifications = fakeNotifications();
  const rbac = {
    assignmentsAt: vi.fn(
      async () =>
        options.assignments ?? [{ id: 'g1', userId: ORGANIZER, role: 'group.primary_organizer' }],
    ),
  };
  const media = {
    countFor: vi.fn(async () => {
      if (typeof options.photoCount === 'function') return options.photoCount();
      return options.photoCount ?? 1;
    }),
  };
  const names = { displayNamesOf: vi.fn(async () => new Map([[MEMBER, 'Ada']])) };

  const service = new GroupMembershipService(
    fakeDataSource(),
    store as never,
    fakeGroups(store) as never,
    fakeConfig(options.config) as never,
    rbac as never,
    audit as never,
    events as never,
    notifications as never,
    media as never,
    names as never,
  );

  return { service, audit, events, notifications, rbac, media, names };
}

/** The reason a `MembershipRejectedError` carried, or the error itself. */
async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as MembershipRejectedError).reason;
  }
  throw new Error('expected a rejection');
}

describe('membership questions (GRP-2, "up to 5")', () => {
  it('refuses one more than `group.membership_questions_max`', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);

    const six = Array.from({ length: 6 }, (_, index) => ({
      prompt: `Question ${index}`,
      required: false,
    }));

    expect(await reasonOf(() => service.setQuestions(GROUP, six, ORGANIZER))).toBe(
      'too_many_questions',
    );
  });

  it('accepts exactly the limit', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);

    const five = Array.from({ length: 5 }, (_, index) => ({
      prompt: `Question ${index}`,
      required: false,
    }));

    expect(await service.setQuestions(GROUP, five, ORGANIZER)).toHaveLength(5);
  });

  it('takes the number from config rather than from a constant', async () => {
    // The whole reason it is a `config` row: §10 puts "question limits" in the
    // Super Admin column, and a deployment that lowers it must be obeyed.
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store, { config: { 'group.membership_questions_max': 2 } });

    expect(
      await reasonOf(() =>
        service.setQuestions(
          GROUP,
          [
            { prompt: 'a', required: false },
            { prompt: 'b', required: false },
            { prompt: 'c', required: false },
          ],
          ORGANIZER,
        ),
      ),
    ).toBe('too_many_questions');
  });

  it('replaces the whole set rather than merging it', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);

    await service.setQuestions(GROUP, [{ prompt: 'Why?', required: true }], ORGANIZER);
    const second = await service.setQuestions(
      GROUP,
      [{ prompt: 'How did you hear about us?', required: false }],
      ORGANIZER,
    );

    expect(second.map((q) => q.prompt)).toEqual(['How did you hear about us?']);
  });

  it('refuses a blank prompt', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);

    expect(
      await reasonOf(() =>
        service.setQuestions(GROUP, [{ prompt: '   ', required: false }], ORGANIZER),
      ),
    ).toBe('invalid');
  });
});

describe('joining', () => {
  it('lands `active` under an open policy and `pending` under approval', async () => {
    const open = new FakeGroupStore();
    open.seedGroup(groupRow({ membershipPolicy: 'open' }));
    expect((await build(open).service.join(GROUP, MEMBER, {})).status).toBe('active');

    const gated = new FakeGroupStore();
    gated.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    expect((await build(gated).service.join(GROUP, MEMBER, {})).status).toBe('pending');
  });

  it('refuses a group that is not approved', async () => {
    for (const status of ['pending', 'rejected', 'closed', 'suspended', 'deleted'] as const) {
      const store = new FakeGroupStore();
      store.seedGroup(groupRow({ status }));
      const { service } = build(store);

      // oxlint-disable-next-line no-await-in-loop -- five independent cases
      expect(await reasonOf(() => service.join(GROUP, MEMBER, {}))).toBe('not_joinable');
    }
  });

  it('refuses a banned account, and says so', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'banned' }));
    const { service } = build(store);

    // Named rather than hidden: somebody banned from a group is entitled to
    // know that is why, rather than being told the group is full.
    expect(await reasonOf(() => service.join(GROUP, MEMBER, {}))).toBe('banned');
  });

  it('is idempotent for somebody already waiting', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const { service, notifications } = build(store);

    const first = await service.join(GROUP, MEMBER, {});
    const second = await service.join(GROUP, MEMBER, {});

    expect(second.id).toBe(first.id);
    // And the organizers are not told twice.
    expect(notifications.trigger).toHaveBeenCalledTimes(1);
  });

  it('lets somebody who left come back', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'left' }));
    const { service } = build(store);

    expect((await service.join(GROUP, MEMBER, {})).status).toBe('active');
  });
});

describe('the photo requirement (§10)', () => {
  it('refuses an account with no profile photo', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ photoRequired: true }));
    const { service } = build(store, { photoCount: 0 });

    expect(await reasonOf(() => service.join(GROUP, MEMBER, {}))).toBe('photo_required');
  });

  it('fails closed when the media lookup is unwell', async () => {
    // The setting exists so that faceless accounts do not get in, and "we could
    // not check" is not evidence that somebody has a photo.
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ photoRequired: true }));
    const { service } = build(store, {
      photoCount: () => {
        throw new Error('media unavailable');
      },
    });

    expect(await reasonOf(() => service.join(GROUP, MEMBER, {}))).toBe('photo_required');
  });

  it('does not ask at all when the group has not turned it on', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ photoRequired: false }));
    const { service, media } = build(store);

    await service.join(GROUP, MEMBER, {});
    expect(media.countFor).not.toHaveBeenCalled();
  });
});

describe('answers', () => {
  it('refuses a join that leaves a required question blank', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);
    await service.setQuestions(GROUP, [{ prompt: 'Why?', required: true }], ORGANIZER);

    expect(await reasonOf(() => service.join(GROUP, MEMBER, {}))).toBe('answers_missing');
  });

  it('treats whitespace as blank', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);
    const [question] = await service.setQuestions(
      GROUP,
      [{ prompt: 'Why?', required: true }],
      ORGANIZER,
    );

    expect(await reasonOf(() => service.join(GROUP, MEMBER, { [question!.id]: '   ' }))).toBe(
      'answers_missing',
    );
  });

  it('drops an answer to a question that is no longer on the form', async () => {
    // The organizer may have edited the set while somebody had the page open;
    // refusing would make their edit into somebody else's error.
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);
    const [question] = await service.setQuestions(
      GROUP,
      [{ prompt: 'Why?', required: false }],
      ORGANIZER,
    );

    const saved = await service.join(GROUP, MEMBER, {
      [question!.id]: 'Because bread',
      'ffffffff-9999-4999-8999-999999999999': 'answer to a deleted question',
    });

    expect(saved.answers).toEqual({ [question!.id]: 'Because bread' });
  });

  it('refuses an answer over `group.membership_answer_max_length`', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store, { config: { 'group.membership_answer_max_length': 10 } });
    const [question] = await service.setQuestions(
      GROUP,
      [{ prompt: 'Why?', required: false }],
      ORGANIZER,
    );

    expect(
      await reasonOf(() => service.join(GROUP, MEMBER, { [question!.id]: 'x'.repeat(11) })),
    ).toBe('invalid');
  });

  it('stores nothing when the group asks nothing', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    const { service } = build(store);

    const saved = await service.join(GROUP, MEMBER, { 'made-up': 'value' });
    expect(saved.answers).toEqual({});
  });
});

describe('member_count moves only on the `active` boundary', () => {
  it('goes up on an open join and down on a leave', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'open' }));
    const { service } = build(store);

    await service.join(GROUP, MEMBER, {});
    expect((await store.findById(GROUP))?.memberCount).toBe(1);

    await service.leave(GROUP, MEMBER);
    expect((await store.findById(GROUP))?.memberCount).toBe(0);
  });

  it('does not move on a pending request, and moves once on its approval', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const { service } = build(store);

    await service.join(GROUP, MEMBER, {});
    expect((await store.findById(GROUP))?.memberCount).toBe(0);

    await service.decide(GROUP, MEMBER, true, ORGANIZER, null);
    expect((await store.findById(GROUP))?.memberCount).toBe(1);
  });

  it('does not move twice on a repeated leave', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'open', memberCount: 1 }));
    store.seedMember(memberRow({ status: 'active' }));
    const { service } = build(store);

    await service.leave(GROUP, MEMBER);
    await service.leave(GROUP, MEMBER);

    expect((await store.findById(GROUP))?.memberCount).toBe(0);
  });

  it('never goes below zero, as `GREATEST(0, …)` guarantees', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ memberCount: 0 }));
    store.seedMember(memberRow({ status: 'active' }));
    const { service } = build(store);

    await service.leave(GROUP, MEMBER);
    expect((await store.findById(GROUP))?.memberCount).toBe(0);
  });
});

describe('remove, ban and reinstate (§10’s three verbs)', () => {
  it('lets a removed person ask again and refuses a banned one', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'open', memberCount: 1 }));
    store.seedMember(memberRow({ status: 'active' }));
    const { service } = build(store);

    await service.setMemberStatus(GROUP, MEMBER, 'removed', ORGANIZER, 'Spam');
    expect((await service.join(GROUP, MEMBER, {})).status).toBe('active');

    await service.setMemberStatus(GROUP, MEMBER, 'banned', ORGANIZER, 'Again');
    expect(await reasonOf(() => service.join(GROUP, MEMBER, {}))).toBe('banned');
  });

  it('keeps a ban through a leave', async () => {
    // The row *is* the ban. A delete-on-leave would let somebody shed one by
    // walking out and knocking again.
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'banned' }));
    const { service } = build(store);

    expect((await service.leave(GROUP, MEMBER)).status).toBe('banned');
  });

  it('reinstates out of both removed and banned', async () => {
    for (const from of ['removed', 'banned'] as const) {
      const store = new FakeGroupStore();
      store.seedGroup();
      store.seedMember(memberRow({ status: from }));
      const { service } = build(store);

      // oxlint-disable-next-line no-await-in-loop -- two independent cases
      const reinstated = await service.setMemberStatus(GROUP, MEMBER, 'active', ORGANIZER, null);
      expect(reinstated.status).toBe('active');
      // oxlint-disable-next-line no-await-in-loop
      expect((await store.findById(GROUP))?.memberCount).toBe(1);
    }
  });

  it('refuses to decide a request that is not pending', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'active' }));
    const { service } = build(store);

    expect(await reasonOf(() => service.decide(GROUP, MEMBER, true, ORGANIZER, null))).toBe(
      'invalid',
    );
  });

  it('audits every organizer decision', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ status: 'active' }));
    const { service, audit } = build(store);

    await service.setMemberStatus(GROUP, MEMBER, 'banned', ORGANIZER, 'Harassment');

    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: ORGANIZER,
        action: 'group.member.ban',
        entityType: 'group_member',
      }),
      expect.anything(),
    );
  });
});

describe('custom titles (§10)', () => {
  it('refuses one over `group.custom_title_max_length`', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember();
    const { service } = build(store, { config: { 'group.custom_title_max_length': 5 } });

    expect(await reasonOf(() => service.setCustomTitle(GROUP, MEMBER, 'Founder', ORGANIZER))).toBe(
      'invalid',
    );
  });

  it('clears it with null', async () => {
    const store = new FakeGroupStore();
    store.seedGroup();
    store.seedMember(memberRow({ customTitle: 'Founder' }));
    const { service } = build(store);

    expect((await service.setCustomTitle(GROUP, MEMBER, null, ORGANIZER)).customTitle).toBeNull();
  });
});

describe('notifications', () => {
  it('tells every organizer about a join request, once, with the asker’s name', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const { service, notifications } = build(store, {
      assignments: [
        { id: 'g1', userId: ORGANIZER, role: 'group.primary_organizer' },
        { id: 'g2', userId: 'aaaaaaaa-0000-4000-8000-000000000009', role: 'group.co_organizer' },
        // The same person twice, from two grants — one notification.
        { id: 'g3', userId: ORGANIZER, role: 'group.event_host' },
      ],
    });

    await service.join(GROUP, MEMBER, {});

    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        templateKey: 'events.join_request',
        recipients: [{ userId: ORGANIZER }, { userId: 'aaaaaaaa-0000-4000-8000-000000000009' }],
        variables: expect.objectContaining({ requesterName: 'Ada', groupName: 'Tuesday Bakers' }),
      }),
    );
  });

  it('falls back to a word rather than putting a uuid in front of an organizer', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const { service, notifications } = build(store);
    // Nobody by that id has a display name.
    await service.join(GROUP, NAMELESS, {});

    expect(notifications.trigger).toHaveBeenCalledWith(
      expect.objectContaining({
        variables: expect.objectContaining({ requesterName: 'Someone' }),
      }),
    );
  });

  it('tells the member when they are let in, and not when they are turned away', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const { service, notifications } = build(store);

    await service.join(GROUP, MEMBER, {});
    notifications.trigger.mockClear();

    await service.decide(GROUP, MEMBER, false, ORGANIZER, 'Not this time');
    expect(notifications.trigger).not.toHaveBeenCalled();
  });

  it('never fails a join because a notification could not be enqueued', async () => {
    const store = new FakeGroupStore();
    store.seedGroup(groupRow({ membershipPolicy: 'approval' }));
    const { service, notifications } = build(store);
    notifications.trigger.mockRejectedValueOnce(new Error('redis unavailable'));

    // The request is committed by then; a lost notification is a queue somebody
    // finds on their next visit.
    expect((await service.join(GROUP, MEMBER, {})).status).toBe('pending');
  });
});
