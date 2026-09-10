/**
 * Blocks, reports and follows — `SOC-1`, feature map §19 rows 2 and 10.
 *
 * The block assertions are TASK-024's "block test across surfaces" in its unit
 * form: the *cascade* (friendship and both follows gone, in one transaction),
 * the *symmetry* (either direction refuses), the *silence* (unblocking restores
 * nothing) and the `SOCIAL_GRAPH` port, which is the only thing four other
 * modules will ever see. The surfaces themselves — a profile preview, an inbox
 * — are the integration suite's, because a fake registry cannot prove that
 * `ProfilePrivacyService` asks.
 *
 * The follow assertions are about the registry: an unclaimed target type
 * refuses, a contributor that throws refuses, and the ceiling is checked only
 * when a row would actually be written.
 */

import { describe, expect, it } from 'vitest';

import {
  BlockRejectedError,
  BlockService,
} from '../../../src/modules/social/blocks/block.service.js';
import { SocialGraphService } from '../../../src/modules/social/blocks/social-graph.service.js';
import { FollowTargetRegistry } from '../../../src/modules/social/follows/follow-target.registry.js';
import {
  FollowRejectedError,
  FollowService,
} from '../../../src/modules/social/follows/follow.service.js';
import { MessagingRulesService } from '../../../src/modules/social/messaging/messaging-rules.service.js';
import {
  ALICE,
  BOB,
  BUSINESS,
  CAROL,
  COLLECTION,
  CONTEXT,
  FakeBlockStore,
  FakeFollowStore,
  FakeFriendStore,
  FakeSocialEvents,
  fakeConfig,
  fakeDataSource,
} from './support/social-fakes.js';

function buildBlocks() {
  const blocks = new FakeBlockStore();
  const friends = new FakeFriendStore();
  const follows = new FakeFollowStore();
  const events = new FakeSocialEvents();
  const service = new BlockService(
    fakeDataSource(),
    blocks as never,
    friends as never,
    follows as never,
    events as never,
  );
  return { blocks, friends, follows, events, service };
}

function buildFollows(config: Record<string, unknown> = {}) {
  const store = new FakeFollowStore();
  const registry = new FollowTargetRegistry();
  const blocks = new FakeBlockStore();
  const service = new FollowService(
    store as never,
    registry,
    blocks as never,
    new MessagingRulesService(fakeConfig(config)),
  );
  return { store, registry, blocks, service };
}

describe('blocking severs everything in one go', () => {
  it('removes the friendship and both follows', async () => {
    const { service, blocks, friends, follows } = buildBlocks();

    friends.seed(ALICE, BOB, 'accepted', ALICE);
    await follows.follow(ALICE, 'user', BOB);
    await follows.follow(BOB, 'user', ALICE);
    await follows.follow(ALICE, 'business', BUSINESS);

    await service.block(ALICE, BOB);

    expect(await blocks.existsBetween(ALICE, BOB)).toBe(true);
    expect(await friends.find(ALICE, BOB)).toBeNull();
    expect(await follows.exists(ALICE, 'user', BOB)).toBe(false);
    expect(await follows.exists(BOB, 'user', ALICE)).toBe(false);
    // A block says nothing about a business either of them follows.
    expect(await follows.exists(ALICE, 'business', BUSINESS)).toBe(true);
  });

  it('deletes the friendship rather than moving it to `removed`', async () => {
    // `removed` is a state a later request may reopen after the cool-off. A
    // blocked pair must not keep a row with a path back to a friendship neither
    // of them asked for again.
    const { service, friends } = buildBlocks();
    friends.seed(ALICE, BOB, 'accepted', ALICE);

    await service.block(ALICE, BOB);
    expect(friends.rows.size).toBe(0);
  });

  it('is idempotent, and announces each call', async () => {
    const { service, events } = buildBlocks();
    await service.block(ALICE, BOB);
    await service.block(ALICE, BOB);
    expect(events.published.filter((event) => event.name === 'social.blocked')).toHaveLength(2);
  });

  it('refuses to block yourself', async () => {
    const { service } = buildBlocks();
    await expect(service.block(ALICE, ALICE)).rejects.toBeInstanceOf(BlockRejectedError);
  });
});

describe('unblocking undoes the block and nothing else', () => {
  it('restores neither the friendship nor the follows', async () => {
    const { service, friends, follows } = buildBlocks();
    friends.seed(ALICE, BOB, 'accepted', ALICE);
    await follows.follow(ALICE, 'user', BOB);

    await service.block(ALICE, BOB);
    await service.unblock(ALICE, BOB);

    expect(await friends.find(ALICE, BOB)).toBeNull();
    expect(await follows.exists(ALICE, 'user', BOB)).toBe(false);
  });

  it('refuses to lift a block this account did not place', async () => {
    const { service, blocks } = buildBlocks();
    blocks.block(BOB, ALICE);

    // Alice cannot lift Bob's block, and the refusal does not confirm it exists
    // beyond saying she has not placed one.
    await expect(service.unblock(ALICE, BOB)).rejects.toMatchObject({ reason: 'not_found' });
  });
});

describe('SOCIAL_GRAPH — the only thing other modules see', () => {
  it('answers a block in either direction and never says which', async () => {
    const { blocks, friends } = buildBlocks();
    const graph = new SocialGraphService(blocks as never, friends as never);

    blocks.block(BOB, ALICE);
    expect(await graph.isBlockedEitherWay(ALICE, BOB)).toBe(true);
    expect(await graph.isBlockedEitherWay(BOB, ALICE)).toBe(true);
    // The port has no method that could distinguish them.
    expect(Object.keys(graph)).not.toContain('blockedBy');
  });

  it('lists everyone blocked in either direction, once', async () => {
    const { blocks, friends } = buildBlocks();
    const graph = new SocialGraphService(blocks as never, friends as never);

    blocks.block(ALICE, BOB);
    blocks.block(CAROL, ALICE);
    blocks.block(BOB, ALICE);

    expect([...(await graph.blockedIdsFor(ALICE))].toSorted()).toEqual([BOB, CAROL].toSorted());
  });

  it('answers `areFriends` only for an accepted pair', async () => {
    const { blocks, friends } = buildBlocks();
    const graph = new SocialGraphService(blocks as never, friends as never);

    friends.seed(ALICE, BOB, 'pending', ALICE);
    expect(await graph.areFriends(ALICE, BOB)).toBe(false);

    friends.seed(ALICE, BOB, 'accepted', ALICE);
    expect(await graph.areFriends(ALICE, BOB)).toBe(true);
  });
});

describe('reports', () => {
  it('requires a note for the reasons config names, and only those', async () => {
    const { service } = buildBlocks();

    await expect(
      service.report(ALICE, { reportedUserId: BOB, reason: 'other' }, ['other']),
    ).rejects.toMatchObject({ reason: 'note_required' });

    await expect(
      service.report(ALICE, { reportedUserId: BOB, reason: 'spam' }, ['other']),
    ).resolves.toMatchObject({ reason: 'spam' });
  });

  it('treats whitespace as no note at all', async () => {
    const { service } = buildBlocks();
    await expect(
      service.report(ALICE, { reportedUserId: BOB, reason: 'other', note: '   ' }, ['other']),
    ).rejects.toMatchObject({ reason: 'note_required' });
  });

  it('is idempotent for the same pair and context', async () => {
    const { service, blocks } = buildBlocks();
    const first = await service.report(ALICE, { reportedUserId: BOB, reason: 'spam' }, []);
    const second = await service.report(ALICE, { reportedUserId: BOB, reason: 'spam' }, []);

    expect(second.id).toBe(first.id);
    expect(blocks.reports).toHaveLength(1);
  });

  it('does not block', async () => {
    // Two buttons, two meanings. Conflating them either over-blocks or
    // under-reports.
    const { service, blocks } = buildBlocks();
    await service.report(ALICE, { reportedUserId: BOB, reason: 'spam' }, []);
    expect(await blocks.existsBetween(ALICE, BOB)).toBe(false);
  });

  it('refuses to report yourself', async () => {
    const { service } = buildBlocks();
    await expect(
      service.report(ALICE, { reportedUserId: ALICE, reason: 'spam' }, []),
    ).rejects.toBeInstanceOf(BlockRejectedError);
  });
});

describe('FollowTargetRegistry', () => {
  it('refuses a target type no module has claimed', async () => {
    const { service } = buildFollows();
    // `collection` is P22's and `business` is P19's; neither registers in P24,
    // so both are refused rather than silently written.
    await expect(service.follow(ALICE, 'collection', COLLECTION, CONTEXT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses when a contributor throws', async () => {
    const { service, registry } = buildFollows();
    registry.register({
      targetType: 'business',
      canFollow: async () => {
        throw new Error('the business module is down');
      },
    });

    await expect(service.follow(ALICE, 'business', BUSINESS, CONTEXT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('will not let two modules claim one target type', () => {
    const registry = new FollowTargetRegistry();
    registry.register({ targetType: 'user', canFollow: async () => true });
    expect(() => registry.register({ targetType: 'user', canFollow: async () => true })).toThrow(
      /already claimed/u,
    );
  });
});

describe('following', () => {
  function withUserTarget(config: Record<string, unknown> = {}) {
    const harness = buildFollows(config);
    harness.registry.register({
      targetType: 'user',
      canFollow: async (followerId, targetId) =>
        followerId !== targetId && !(await harness.blocks.existsBetween(followerId, targetId)),
    });
    return harness;
  }

  it('is idempotent', async () => {
    const { service, store } = withUserTarget();
    await service.follow(ALICE, 'user', BOB, CONTEXT);
    await service.follow(ALICE, 'user', BOB, CONTEXT);
    expect(store.rows).toHaveLength(1);
  });

  it('refuses across a block, in either direction, as a 404', async () => {
    const { service, blocks } = withUserTarget();
    blocks.block(BOB, ALICE);
    await expect(service.follow(ALICE, 'user', BOB, CONTEXT)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('refuses to follow yourself', async () => {
    const { service } = withUserTarget();
    await expect(service.follow(ALICE, 'user', ALICE, CONTEXT)).rejects.toBeInstanceOf(
      FollowRejectedError,
    );
  });

  it('checks the ceiling only when a row would be written', async () => {
    const { service, store } = withUserTarget({ 'social.follow_limits': { user: 1 } });
    await service.follow(ALICE, 'user', BOB, CONTEXT);

    // Re-tapping an existing follow at the ceiling must not fail.
    await expect(service.follow(ALICE, 'user', BOB, CONTEXT)).resolves.toBeUndefined();
    await expect(service.follow(ALICE, 'user', CAROL, CONTEXT)).rejects.toMatchObject({
      reason: 'limit',
    });
    expect(store.rows).toHaveLength(1);
  });

  it('treats a target type absent from the limits row as unlimited', async () => {
    // A missing entry is an operator who has not set a ceiling for that type,
    // not a ceiling of zero — which would make a new target type unfollowable
    // until somebody noticed.
    const { service } = withUserTarget({ 'social.follow_limits': {} });
    await expect(service.follow(ALICE, 'user', BOB, CONTEXT)).resolves.toBeUndefined();
  });

  it('hides blocked accounts from a follower list without changing the count', async () => {
    const { service, store, blocks } = withUserTarget();
    await store.follow(BOB, 'business', BUSINESS);
    await store.follow(CAROL, 'business', BUSINESS);
    blocks.block(ALICE, CAROL);

    const page = await service.followers(ALICE, 'business', BUSINESS, { limit: 10, offset: 0 });
    expect(page.items.map((row) => row.followerId)).toEqual([BOB]);
    // The public number is the public number.
    expect(page.total).toBe(2);
  });

  it('unfollowing something you do not follow is not an error', async () => {
    const { service } = withUserTarget();
    await expect(service.unfollow(ALICE, 'user', BOB)).resolves.toBeUndefined();
  });
});
