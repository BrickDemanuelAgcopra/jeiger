/**
 * Two registry contributors this module owns, driven through what they register.
 *
 * - `GroupBroadcastAudience` (P88a): only an approved group can be addressed,
 *   the only audience is `members`, a short page ends the walk, and the export
 *   columns are the join date and the custom title.
 * - `DiscussionDataRightsContributor` (P50, `AUTH-6`): erasure recounts each
 *   liked post once and every post it anonymised, and the export carries the
 *   words and the reputation (or `null` when there is none).
 */

import { describe, expect, it, vi } from 'vitest';

import { GroupBroadcastAudience } from '../../../src/modules/group/broadcasts/group-broadcast-audience.js';
import { DiscussionDataRightsContributor } from '../../../src/modules/group/discussions/discussion-data-rights.contributor.js';
import type {
  DataRightsContributor,
  ErasureOutcome,
} from '../../../src/infra/data-rights/data-rights.types.js';
import { GROUP, MEMBER, ORGANIZER, groupRow } from './support/group-fakes.js';

function audience(store: Record<string, unknown>, can = true) {
  const registry = { register: vi.fn() };
  const rbac = { can: vi.fn(async () => can) };
  const source = new GroupBroadcastAudience(registry as never, store as never, rbac as never);
  source.onModuleInit();
  return { source, registry, rbac };
}

describe('GroupBroadcastAudience', () => {
  it('registers itself for groups', () => {
    const { source, registry } = audience({});
    expect(registry.register).toHaveBeenCalledWith(source);
    expect(source.subjectType).toBe('group');
    expect(source.exportColumns).toEqual(['joined_at', 'custom_title']);
  });

  it('describes an approved group and nothing else', async () => {
    const approved = audience({ findById: async () => groupRow() });
    expect(await approved.source.describe(GROUP)).toEqual({ name: 'Tuesday Bakers' });

    const pending = audience({ findById: async () => groupRow({ status: 'pending' }) });
    expect(await pending.source.describe(GROUP)).toBeNull();

    const missing = audience({ findById: async () => undefined });
    expect(await missing.source.describe(GROUP)).toBeNull();
  });

  it('asks the broadcast permission at the group', async () => {
    const { source, rbac } = audience({}, false);
    expect(await source.mayBroadcast(ORGANIZER, GROUP)).toBe(false);
    expect(rbac.can).toHaveBeenCalledWith(ORGANIZER, 'permission.group.broadcast', GROUP);
  });

  it('counts and pages members, and refuses any other audience', async () => {
    const { source } = audience({
      activeMemberCount: async () => 3,
      activeMemberPage: async (_group: string, _after: string | null, limit: number) =>
        [MEMBER, ORGANIZER, 'third'].slice(0, limit),
    });
    expect(await source.count(GROUP, 'members')).toBe(3);
    expect(await source.page(GROUP, 'members', null, 2)).toEqual({
      userIds: [MEMBER, ORGANIZER],
      nextCursor: ORGANIZER,
    });
    expect(await source.page(GROUP, 'members', null, 5)).toEqual({
      userIds: [MEMBER, ORGANIZER, 'third'],
      nextCursor: null,
    });
    await expect(source.count(GROUP, 'attending' as never)).rejects.toThrow(/no "attending"/u);
    await expect(source.page(GROUP, 'waitlist' as never, null, 1)).rejects.toThrow();
  });

  it('answers membership among a list and the export cells', async () => {
    const joined = new Date('2026-01-01T00:00:00.000Z');
    const { source } = audience({
      activeMembersAmong: async () => [
        { userId: MEMBER, joinedAt: joined, customTitle: 'Host' },
        { userId: ORGANIZER, joinedAt: null, customTitle: null },
      ],
    });
    expect([...(await source.among(GROUP, [MEMBER, ORGANIZER]))]).toEqual([MEMBER, ORGANIZER]);
    const cells = await source.exportCells(GROUP, [MEMBER, ORGANIZER]);
    expect(cells.get(MEMBER)).toEqual(['2026-01-01T00:00:00.000Z', 'Host']);
    expect(cells.get(ORGANIZER)).toEqual([null, null]);
  });
});

describe('DiscussionDataRightsContributor', () => {
  const created = new Date('2026-02-01T00:00:00.000Z');

  function contributor(reputation: unknown) {
    const manager = { name: 'tx' };
    const calls: unknown[][] = [];
    const record =
      (name: string, answer: unknown) =>
      async (...args: unknown[]) => {
        calls.push([name, ...args.filter((arg) => arg !== manager)]);
        return answer;
      };
    const store = {
      transaction: async (work: (m: unknown) => Promise<unknown>) => work(manager),
      eraseEngagement: record('eraseEngagement', {
        likes: 3,
        follows: 1,
        reports: 2,
        likedDiscussions: ['d1', 'd1'],
        likedReplies: ['r1'],
      }),
      recountDiscussionLikes: record('recountDiscussionLikes', 0),
      recountReplyLikes: record('recountReplyLikes', 0),
      eraseAuthor: record('eraseAuthor', { discussions: 1, replies: 4, touched: ['d1', 'd2'] }),
      recountDiscussion: record('recountDiscussion', undefined),
      forgetModerator: record('forgetModerator', 5),
      authoredDiscussions: async () => [
        {
          id: 'd1',
          groupId: GROUP,
          title: 'T',
          body: 'B',
          status: 'published',
          createdAt: created,
        },
      ],
      authoredReplies: async () => [
        { id: 'r1', discussionId: 'd1', body: 'R', status: 'published', createdAt: created },
      ],
      followsBy: async () => [{ discussionId: 'd1' }],
      reportsBy: async () => [
        {
          discussionId: 'd1',
          replyId: null,
          reason: 'spam',
          note: null,
          status: 'open',
          createdAt: created,
        },
      ],
    };
    const insights = {
      deleteReputation: record('deleteReputation', 1),
      reputationOf: async () => reputation,
    };
    const registry = { register: vi.fn() };
    new DiscussionDataRightsContributor(
      registry as never,
      store as never,
      insights as never,
    ).onModuleInit();
    const registered = registry.register.mock.calls[0]?.[0] as DataRightsContributor;
    return { registered, calls };
  }

  it('erases engagement, authorship, moderation and reputation, recounting once each', async () => {
    const { registered, calls } = contributor(undefined);
    expect(registered.name).toBe('group-discussions');

    const outcome = (await registered.erase(MEMBER)) as ErasureOutcome;

    expect(outcome).toEqual({
      removed: {
        group_discussion_likes: 3,
        group_discussion_follows: 1,
        group_discussion_reports: 2,
        organizer_reputation: 1,
      },
      retained: {
        group_discussions_anonymised: 1,
        group_discussion_replies_anonymised: 4,
        group_discussion_moderation_anonymised: 5,
      },
    });
    expect(calls.map((call) => call.join(':'))).toEqual([
      `eraseEngagement:${MEMBER}`,
      'recountDiscussionLikes:d1',
      'recountReplyLikes:r1',
      `eraseAuthor:${MEMBER}`,
      'recountDiscussion:d1',
      'recountDiscussion:d2',
      `forgetModerator:${MEMBER}`,
      `deleteReputation:${MEMBER}`,
    ]);
  });

  it('exports the words, follows and reports, with no reputation when there is none', async () => {
    const { registered } = contributor(undefined);
    const exported = await registered.exportFor(MEMBER);
    expect(exported).toEqual({
      discussions: [
        {
          id: 'd1',
          groupId: GROUP,
          title: 'T',
          body: 'B',
          status: 'published',
          createdAt: created.toISOString(),
        },
      ],
      replies: [
        {
          id: 'r1',
          discussionId: 'd1',
          body: 'R',
          status: 'published',
          createdAt: created.toISOString(),
        },
      ],
      follows: [{ discussionId: 'd1' }],
      reports: [
        {
          discussionId: 'd1',
          replyId: null,
          reason: 'spam',
          note: null,
          status: 'open',
          createdAt: created.toISOString(),
        },
      ],
      reputation: null,
    });
  });

  it('exports the score and recognitions when a reputation exists', async () => {
    const { registered } = contributor({
      score: 0.8,
      superOrganizer: true,
      featured: false,
      computedAt: created,
    });
    expect(((await registered.exportFor(MEMBER)) as Record<string, unknown>)['reputation']).toEqual(
      {
        score: 0.8,
        superOrganizer: true,
        featured: false,
        computedAt: created.toISOString(),
      },
    );
  });
});
