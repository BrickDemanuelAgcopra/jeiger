/**
 * Friends — `SOC-1`, feature map §19 row 1.
 *
 * The state machine is asserted **transition by transition**, both directions,
 * because `FRIENDSHIP_TRANSITIONS` is data that two clients render buttons from
 * and a table nobody walks is a table that drifts from the service enforcing it.
 *
 * The rest is the handful of rules that are easy to get subtly wrong and
 * impossible to see from a green build:
 *
 *  - asking somebody who has already asked you **accepts** rather than 409s;
 *  - the cool-off applies to the person who was declined and not to the one who
 *    did the declining;
 *  - withdrawing your own request is `removed`, not `declined`, so it does not
 *    start a cool-off against yourself;
 *  - a block is a 404 that is indistinguishable from an id that never existed;
 *  - the flag being off is a refusal on *every* entry point, including the two
 *    read-only ones.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  FRIENDSHIP_STATES,
  FRIENDSHIP_TRANSITIONS,
  isFriendshipTransitionAllowed,
} from '@jeiger/contracts';

import { FriendActivityRegistry } from '../../../src/modules/social/friends/friend-activity.registry.js';
import { MessagingRulesService } from '../../../src/modules/social/messaging/messaging-rules.service.js';
import {
  FriendRejectedError,
  FriendService,
} from '../../../src/modules/social/friends/friend.service.js';
import {
  ALICE,
  BOB,
  CAROL,
  CONTEXT,
  FakeBlockStore,
  FakeFlags,
  FakeFriendStore,
  fakeConfig,
  fakeDataSource,
} from './support/social-fakes.js';

function build(config: Record<string, unknown> = {}) {
  const store = new FakeFriendStore();
  const blocks = new FakeBlockStore();
  const flags = new FakeFlags();
  const activity = new FriendActivityRegistry();
  const service = new FriendService(
    fakeDataSource(),
    store as never,
    blocks as never,
    // The real rules service over a fake `ConfigStore`, so these tests assert
    // against the catalogue's own defaults rather than against numbers a fake
    // restated — the `FakeConfigStore` argument, one layer up.
    new MessagingRulesService(fakeConfig(config)),
    flags as never,
    activity,
  );
  return { store, blocks, flags, activity, service };
}

async function reasonOf(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error) {
    if (error instanceof FriendRejectedError) return error.reason;
    throw error;
  }
  throw new Error('expected a refusal');
}

describe('the friendship state machine', () => {
  it('allows exactly the transitions the catalogue states, and no others', () => {
    // The table walked whole. A transition added to `FRIENDSHIP_TRANSITIONS`
    // without being meant is caught here rather than in a client that suddenly
    // renders a button.
    const allowed = new Set<string>();
    for (const [from, targets] of Object.entries(FRIENDSHIP_TRANSITIONS)) {
      for (const to of targets) allowed.add(`${from}->${to}`);
    }

    for (const from of FRIENDSHIP_STATES) {
      for (const to of FRIENDSHIP_STATES) {
        expect(isFriendshipTransitionAllowed(from, to), `${from} -> ${to}`).toBe(
          allowed.has(`${from}->${to}`),
        );
      }
    }
  });

  it('cannot reopen an accepted friendship as pending, and cannot accept a declined one', () => {
    // Both are the cases the table exists to forbid: the first would let one
    // side silently re-open a request, and the second would make the cool-off
    // skippable.
    expect(isFriendshipTransitionAllowed('accepted', 'pending')).toBe(false);
    expect(isFriendshipTransitionAllowed('declined', 'accepted')).toBe(false);
  });
});

describe('FriendService.request', () => {
  it('opens a pending request between two strangers', async () => {
    const { service, store } = build();
    expect(await service.request(ALICE, BOB, CONTEXT)).toBe('pending');
    expect((await store.find(ALICE, BOB))?.state).toBe('pending');
    expect((await store.find(ALICE, BOB))?.requestedBy).toBe(ALICE);
  });

  it('accepts instead of refusing when the other side has already asked', async () => {
    const { service, store } = build();
    store.seed(BOB, ALICE, 'pending', BOB);

    expect(await service.request(ALICE, BOB, CONTEXT)).toBe('accepted');
    expect((await store.find(ALICE, BOB))?.state).toBe('accepted');
  });

  it('refuses a second request from the same side', async () => {
    const { service, store } = build();
    store.seed(ALICE, BOB, 'pending', ALICE);
    expect(await reasonOf(async () => service.request(ALICE, BOB, CONTEXT))).toBe('exists');
  });

  it('refuses when they are already friends', async () => {
    const { service, store } = build();
    store.seed(ALICE, BOB, 'accepted', ALICE);
    expect(await reasonOf(async () => service.request(ALICE, BOB, CONTEXT))).toBe('exists');
  });

  it('holds a declined requester to the cool-off, and lets the decliner ask freely', async () => {
    const { service, store } = build({ 'social.friend_request_cooloff_hours': 24 });

    // Alice asked, Bob declined, an hour ago.
    store.seed(ALICE, BOB, 'declined', ALICE, new Date(Date.now() - 3_600_000));
    expect(await reasonOf(async () => service.request(ALICE, BOB, CONTEXT))).toBe('cooloff');

    // Bob asking Alice is a *new* approach, not a re-request, so it goes
    // through — which is the asymmetry the cool-off is meant to have.
    expect(await service.request(BOB, ALICE, CONTEXT)).toBe('pending');
  });

  it('lets the declined requester ask again once the cool-off has passed', async () => {
    const { service, store } = build({ 'social.friend_request_cooloff_hours': 1 });
    store.seed(ALICE, BOB, 'declined', ALICE, new Date(Date.now() - 7_200_000));
    expect(await service.request(ALICE, BOB, CONTEXT)).toBe('pending');
  });

  it('refuses at the friendship ceiling', async () => {
    const { service, store } = build({ 'social.friends_max': 1 });
    store.seed(ALICE, CAROL, 'accepted', ALICE);
    expect(await reasonOf(async () => service.request(ALICE, BOB, CONTEXT))).toBe('friends_max');
  });

  it('refuses at the pending-request ceiling', async () => {
    const { service, store } = build({ 'social.friend_requests_pending_max': 1 });
    store.seed(ALICE, CAROL, 'pending', ALICE);
    expect(await reasonOf(async () => service.request(ALICE, BOB, CONTEXT))).toBe('pending_max');
  });

  it('refuses to befriend yourself', async () => {
    const { service } = build();
    expect(await reasonOf(async () => service.request(ALICE, ALICE, CONTEXT))).toBe('self');
  });
});

describe('a block is indistinguishable from an account that never existed', () => {
  it('answers not_found in both directions', async () => {
    const { service, blocks } = build();

    blocks.block(BOB, ALICE);
    expect(await reasonOf(async () => service.request(ALICE, BOB, CONTEXT))).toBe('not_found');

    blocks.pairs.clear();
    blocks.block(ALICE, BOB);
    expect(await reasonOf(async () => service.request(ALICE, BOB, CONTEXT))).toBe('not_found');
  });
});

describe('FriendService.accept / decline / remove', () => {
  it('accepts a request the other side opened', async () => {
    const { service, store } = build();
    store.seed(BOB, ALICE, 'pending', BOB);

    await service.accept(ALICE, BOB, CONTEXT);
    expect((await store.find(ALICE, BOB))?.state).toBe('accepted');
  });

  it('refuses to let the requester accept their own request', async () => {
    const { service, store } = build();
    store.seed(ALICE, BOB, 'pending', ALICE);
    expect(await reasonOf(async () => service.accept(ALICE, BOB, CONTEXT))).toBe('not_pending');
  });

  it('declines into `declined` when the other side asked', async () => {
    const { service, store } = build();
    store.seed(BOB, ALICE, 'pending', BOB);

    await service.decline(ALICE, BOB, CONTEXT);
    expect((await store.find(ALICE, BOB))?.state).toBe('declined');
  });

  it('withdraws into `removed` when you asked, so no cool-off applies to you', async () => {
    const { service, store } = build();
    store.seed(ALICE, BOB, 'pending', ALICE);

    await service.decline(ALICE, BOB, CONTEXT);
    expect((await store.find(ALICE, BOB))?.state).toBe('removed');

    // And asking again immediately is allowed, which `declined` would not be.
    expect(await service.request(ALICE, BOB, CONTEXT)).toBe('pending');
  });

  it('lets either side unfriend', async () => {
    const { service, store } = build();
    store.seed(ALICE, BOB, 'accepted', ALICE);

    await service.remove(BOB, ALICE, CONTEXT);
    expect((await store.find(ALICE, BOB))?.state).toBe('removed');
  });

  it('answers not_found for a pair that was never connected', async () => {
    const { service } = build();
    expect(await reasonOf(async () => service.remove(ALICE, BOB, CONTEXT))).toBe('not_found');
  });

  it('answers not_pending for an answered request', async () => {
    const { service, store } = build();
    store.seed(ALICE, BOB, 'accepted', ALICE);
    expect(await reasonOf(async () => service.accept(BOB, ALICE, CONTEXT))).toBe('not_pending');
  });
});

describe('the friends_enabled flag', () => {
  let harness: ReturnType<typeof build>;

  beforeEach(() => {
    harness = build();
    harness.flags.setOn('friends_enabled', false);
  });

  it('refuses every entry point, reads included', async () => {
    const { service } = harness;
    const calls: (() => Promise<unknown>)[] = [
      async () => service.request(ALICE, BOB, CONTEXT),
      async () => service.accept(ALICE, BOB, CONTEXT),
      async () => service.decline(ALICE, BOB, CONTEXT),
      async () => service.remove(ALICE, BOB, CONTEXT),
      async () => service.list(ALICE, 'accepted', { limit: 10, offset: 0 }, CONTEXT),
      async () => service.pending(ALICE, 'incoming', { limit: 10, offset: 0 }, CONTEXT),
      async () => service.activityOfFriends(ALICE, 10, CONTEXT),
      async () => service.assertEnabled(CONTEXT),
    ];

    for (const call of calls) {
      // eslint-disable-next-line no-await-in-loop
      expect(await reasonOf(call)).toBe('disabled');
    }
  });

  it('does not gate `areFriends`, which is the SOCIAL_GRAPH answer', async () => {
    // Turning the friends *feature* off must not make the graph lie to the
    // modules that ask it whether two accounts are connected — a DM control set
    // to `friends` would silently start refusing everybody.
    const { service, store } = harness;
    store.seed(ALICE, BOB, 'accepted', ALICE);
    expect(await service.areFriends(ALICE, BOB)).toBe(true);
  });
});

describe('friends’ activity', () => {
  it('is empty, and says so, until a module registers', async () => {
    const { service, store, activity } = build();
    store.seed(ALICE, BOB, 'accepted', ALICE);

    expect(activity.claimed()).toEqual([]);
    expect(await service.activityOfFriends(ALICE, 10, CONTEXT)).toEqual([]);
  });

  it('merges contributors newest-first and truncates to the limit', async () => {
    const { service, store, activity } = build();
    store.seed(ALICE, BOB, 'accepted', ALICE);

    activity.register({
      name: 'event',
      recentFor: async () => [
        {
          userId: BOB,
          kind: 'event.published',
          subjectType: 'event',
          subjectId: CAROL,
          title: 'Coffee',
          occurredAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    activity.register({
      name: 'group',
      recentFor: async () => [
        {
          userId: BOB,
          kind: 'group.joined',
          subjectType: 'group',
          subjectId: CAROL,
          title: 'Cyclists',
          occurredAt: '2026-02-01T00:00:00.000Z',
        },
      ],
    });

    const items = await service.activityOfFriends(ALICE, 10, CONTEXT);
    expect(items.map((item) => item.kind)).toEqual(['group.joined', 'event.published']);
    expect(activity.claimed()).toEqual(['event', 'group']);
  });

  it('skips a contributor that throws rather than failing the feed', async () => {
    const { service, store, activity } = build();
    store.seed(ALICE, BOB, 'accepted', ALICE);

    activity.register({
      name: 'broken',
      recentFor: async () => {
        throw new Error('the event module is down');
      },
    });
    activity.register({
      name: 'event',
      recentFor: async () => [
        {
          userId: BOB,
          kind: 'event.published',
          subjectType: 'event',
          subjectId: CAROL,
          title: 'Coffee',
          occurredAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    expect((await service.activityOfFriends(ALICE, 10, CONTEXT)).map((item) => item.kind)).toEqual([
      'event.published',
    ]);
  });

  it('asks nobody when the account has no friends', async () => {
    const { service, activity } = build();
    let asked = false;
    activity.register({
      name: 'event',
      recentFor: async () => {
        asked = true;
        return [];
      },
    });

    expect(await service.activityOfFriends(ALICE, 10, CONTEXT)).toEqual([]);
    expect(asked).toBe(false);
  });
});
