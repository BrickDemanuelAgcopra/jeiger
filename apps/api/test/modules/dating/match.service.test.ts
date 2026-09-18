/**
 * `MatchService` (P67 · `DATE-4`): a mutual like becomes one match with a
 * chat, a mover and a window; the first move stops the clock; extend,
 * rematch and unmatch move the row under its lock; the due jobs act only on
 * the instant they were scheduled for; Date Mode off pauses and on resumes
 * by exactly the pause. Every after-commit effect is asserted through the
 * fakes, and a refused decision leaves the row as it was.
 */

import { beforeEach, describe, expect, it } from 'vitest';

import { ConfigValueUnavailableError } from '../../../src/modules/config/config-store.types.js';
import { DatingRejectedError } from '../../../src/modules/dating/dating-errors.js';
import { MatchService } from '../../../src/modules/dating/matches/match.service.js';
import {
  ALICE,
  BOB,
  CARA,
  FakeDatingProfiles,
  FakeResolver,
  FakeVisibilityStore,
} from './support/dating-fakes.js';
import {
  FakeDatingLikes,
  FakeFlags,
  FakeMatchChats,
  FakeMatchEvents,
  FakeMatchNotifications,
  FakeMatchStore,
  FakeQueues,
  FakeTrustReports,
  matchRow,
} from './support/match-fakes.js';
import { FakeScopedConfig } from './support/swipe-fakes.js';

const NOW = new Date('2026-09-17T12:00:00.000Z');
const HOUR = 3_600_000;

const actorOf = (userId: string) => ({
  userId,
  entitlement: { userId, audience: 'consumer' as const, country: 'GB' },
});

let store: FakeMatchStore;
let config: FakeScopedConfig;
let flags: FakeFlags;
let resolver: FakeResolver;
let queues: FakeQueues;
let notifications: FakeMatchNotifications;
let events: FakeMatchEvents;
let profiles: FakeDatingProfiles;
let likes: FakeDatingLikes;
let chats: FakeMatchChats;
let trust: FakeTrustReports;
let visibility: FakeVisibilityStore;
let service: MatchService;

function facts(
  userId: string,
  overrides: Partial<{
    gender: string;
    orientations: string[];
    openingMoves: number;
    datingEnabled: boolean;
  }> = {},
) {
  return {
    userId,
    datingEnabled: true,
    gender: 'woman',
    orientations: ['straight'],
    openingMoves: 0,
    country: 'GB',
    ...overrides,
  };
}

beforeEach(() => {
  store = new FakeMatchStore();
  config = new FakeScopedConfig();
  config.unavailable = (key) => new ConfigValueUnavailableError(key);
  flags = new FakeFlags();
  resolver = new FakeResolver();
  queues = new FakeQueues();
  notifications = new FakeMatchNotifications();
  events = new FakeMatchEvents();
  profiles = new FakeDatingProfiles();
  profiles.matchFacts.set(ALICE, facts(ALICE, { gender: 'woman', openingMoves: 1 }));
  profiles.matchFacts.set(BOB, facts(BOB, { gender: 'man' }));
  profiles.matchFacts.set(CARA, facts(CARA, { gender: 'woman' }));
  likes = new FakeDatingLikes();
  likes.setMutual(ALICE, BOB);
  chats = new FakeMatchChats();
  trust = new FakeTrustReports();
  visibility = new FakeVisibilityStore();
  service = new MatchService(
    store as never,
    config as never,
    flags as never,
    resolver as never,
    queues as never,
    notifications as never,
    events as never,
    profiles,
    likes,
    chats,
    trust as never,
    visibility as never,
  );
});

/** Bumble's rule, against the keys these fixtures use. */
function womanMovesFirst(): void {
  config.set('match.first_move_rules', 'global', {
    rules: [{ mover: { genders: ['woman'] }, other: { genders: ['man'] } }],
  });
}

describe('a mutual like becomes a match', () => {
  it('writes one row, opens the chat, schedules the expiry and tells both people', async () => {
    womanMovesFirst();
    const outcome = await service.createFromMutualLike(BOB, ALICE, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);

    expect(outcome.created).toBe(true);
    expect(outcome.match).toMatchObject({
      userA: ALICE,
      userB: BOB,
      status: 'active',
      firstMover: ALICE,
      firstMoveBypass: false,
      conversationId: chats.opened[0] === undefined ? null : expect.any(String),
    });
    expect(outcome.match.expiresAt.getTime()).toBe(NOW.getTime() + 24 * HOUR);
    expect(store.locks).toContain(`pair:${[ALICE, BOB].toSorted().join(':')}`);

    expect(chats.opened).toEqual([{ matchId: outcome.match.id, userIds: [ALICE, BOB] }]);
    expect(queues.added.map((job) => [job.name, job.options['delay']])).toEqual([
      ['match-expire', 24 * HOUR],
    ]);
    expect(events.created.map((event) => event.matchId)).toEqual([outcome.match.id]);

    const triggers = notifications.triggered.map((trigger) => ({
      key: trigger.templateKey,
      to: trigger.recipients[0]?.userId,
      youMoveFirst: trigger.variables?.['youMoveFirst'],
      hoursLeft: trigger.variables?.['hoursLeft'],
    }));
    expect(triggers).toEqual([
      { key: 'dating.new_match', to: ALICE, youMoveFirst: true, hoursLeft: 24 },
      { key: 'dating.new_match', to: BOB, youMoveFirst: false, hoursLeft: 24 },
    ]);
    expect(new Set(notifications.keys()).size).toBe(2);
  });

  it('records the Opening-Move bypass when the mover has one and the flag is on for them', async () => {
    womanMovesFirst();
    flags.on.set('opening_moves', true);
    const outcome = await service.createFromMutualLike(ALICE, BOB, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);

    expect(outcome.match.firstMover).toBe(ALICE);
    expect(outcome.match.firstMoveBypass).toBe(true);
    expect(flags.asked).toEqual([
      { key: 'opening_moves', context: { userId: ALICE, userType: 'consumer', country: 'GB' } },
    ]);
    // With the bypass, nobody is told they must move first.
    expect(notifications.triggered.map((t) => t.variables?.['youMoveFirst'])).toEqual([
      false,
      false,
    ]);
  });

  it('gives no bypass when the flag is off, and none when the mover has no Opening Move', async () => {
    womanMovesFirst();
    profiles.matchFacts.set(ALICE, facts(ALICE, { gender: 'woman', openingMoves: 0 }));
    flags.on.set('opening_moves', true);
    const outcome = await service.createFromMutualLike(ALICE, BOB, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    expect(outcome.match.firstMoveBypass).toBe(false);
  });

  it('names no mover under the shipped default, so either may write', async () => {
    const outcome = await service.createFromMutualLike(ALICE, BOB, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    expect(outcome.match.firstMover).toBeNull();
    expect(flags.asked).toEqual([]);
  });

  it('re-verifies the like and both people’s Date Mode before writing anything', async () => {
    likes.setMutual(ALICE, BOB, false);
    expect(await service.createFromMutualLike(ALICE, BOB, NOW)).toEqual({ skipped: 'not_mutual' });

    likes.setMutual(ALICE, BOB);
    profiles.matchFacts.set(BOB, facts(BOB, { gender: 'man', datingEnabled: false }));
    expect(await service.createFromMutualLike(ALICE, BOB, NOW)).toEqual({ skipped: 'mode_off' });

    profiles.matchFacts.delete(BOB);
    expect(await service.createFromMutualLike(ALICE, BOB, NOW)).toEqual({ skipped: 'no_profile' });

    expect(store.rows.size).toBe(0);
    expect(chats.opened).toEqual([]);
    expect(notifications.triggered).toEqual([]);
  });

  it('is idempotent: a redelivered envelope finds the row and tells nobody twice', async () => {
    const first = await service.createFromMutualLike(ALICE, BOB, NOW);
    const second = await service.createFromMutualLike(BOB, ALICE, NOW);
    if ('skipped' in first || 'skipped' in second) throw new Error('skipped');

    expect(second.created).toBe(false);
    expect(second.match.id).toBe(first.match.id);
    expect(store.rows.size).toBe(1);
    expect(chats.opened).toHaveLength(1);
    expect(notifications.triggered).toHaveLength(2);
    expect(queues.added).toHaveLength(1);
  });

  it('a chat that could not be opened throws, and the redelivery finishes the creation once', async () => {
    chats.failOpen = true;
    await expect(service.createFromMutualLike(ALICE, BOB, NOW)).rejects.toThrow(/social is down/u);
    expect(store.rows.size).toBe(1);
    expect(notifications.triggered).toEqual([]);
    expect(events.created).toEqual([]);

    chats.failOpen = false;
    const retried = await service.createFromMutualLike(ALICE, BOB, NOW);
    if ('skipped' in retried) throw new Error(retried.skipped);
    expect(retried.created).toBe(false);
    expect(retried.match.conversationId).not.toBeNull();
    expect(notifications.triggered).toHaveLength(2);
    expect(events.created).toHaveLength(1);
    expect(queues.added).toHaveLength(1);
  });

  it('schedules the expiring notice per person only when the offset is configured', async () => {
    config.set('match.expiring_notice_hours', 'global', 2);
    const outcome = await service.createFromMutualLike(ALICE, BOB, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);

    expect(queues.added.map((job) => [job.name, job.options['delay']])).toEqual([
      ['match-expire', 24 * HOUR],
      ['match-expiring', 22 * HOUR],
      ['match-expiring', 22 * HOUR],
    ]);
    expect(new Set(queues.keys()).size).toBe(3);
  });

  it('a queue that is down costs the mirror, not the match', async () => {
    queues.failAdd = true;
    const outcome = await service.createFromMutualLike(ALICE, BOB, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    expect(outcome.match.status).toBe('active');
    expect(notifications.triggered).toHaveLength(2);
  });
});

describe('the first move', () => {
  it('is recorded once, removes the mirrors and is announced', async () => {
    womanMovesFirst();
    const outcome = await service.createFromMutualLike(ALICE, BOB, NOW);
    if ('skipped' in outcome) throw new Error(outcome.skipped);
    const conversationId = outcome.match.conversationId as string;

    expect(await service.recordFirstMove(conversationId, ALICE, NOW)).toBe(true);
    expect(store.rows.get(outcome.match.id)?.firstMessageAt).toEqual(NOW);
    expect(queues.removed).toHaveLength(3);
    expect(events.changes()).toEqual(['first_move']);

    // The backstop finds nothing to do.
    expect(await service.recordFirstMove(conversationId, BOB, NOW)).toBe(false);
    expect(events.changes()).toEqual(['first_move']);
  });

  it('a conversation with no match behind it records nothing', async () => {
    expect(await service.recordFirstMove('77777777-0000-4000-8000-000000000999', ALICE, NOW)).toBe(
      false,
    );
  });
});

describe('extend', () => {
  it('adds match.extend_hours to the deadline, up to match.extend_limit, replacing the mirror', async () => {
    config.set('match.extend_limit', 'global', 2);
    const row = store.seed(matchRow({ createdAt: NOW }));

    const once = await service.extend(actorOf(ALICE), row.id, new Date(NOW.getTime() + HOUR));
    expect(once.extend).toMatchObject({ count: 1, limit: 2, hours: 72, allowed: true });
    expect(Date.parse(once.expiresAt)).toBe(row.expiresAt.getTime() + 72 * HOUR);
    expect(queues.removed).toEqual([
      expect.stringContaining('match-expire'),
      expect.stringContaining('match-expiring'),
      expect.stringContaining('match-expiring'),
    ]);
    expect(queues.added.map((job) => job.name)).toEqual(['match-expire']);
    expect(events.changes()).toEqual(['extended']);

    const twice = await service.extend(actorOf(BOB), row.id, new Date(NOW.getTime() + 2 * HOUR));
    expect(twice.extend).toMatchObject({ count: 2, allowed: false, reason: 'limit_reached' });

    await expect(service.extend(actorOf(ALICE), row.id, NOW)).rejects.toMatchObject({
      reason: 'conflict',
      details: { reason: 'limit_reached' },
    });
    expect(store.rows.get(row.id)?.extendCount).toBe(2);
  });

  it('refuses 503 unconfigured while match.extend_limit has no row (PRD §12 q7)', async () => {
    const row = store.seed(matchRow());
    await expect(service.extend(actorOf(ALICE), row.id, NOW)).rejects.toMatchObject({
      reason: 'unavailable',
      details: { reason: 'unconfigured' },
    });
    expect(store.rows.get(row.id)?.extendCount).toBe(0);
  });

  it('names every refusal: already moved, paused, expired, not active', async () => {
    config.set('match.extend_limit', 'global', 3);
    const refusal = async (overrides: Parameters<typeof matchRow>[0], at = NOW) => {
      const row = store.seed(
        matchRow({
          id: `99999999-0000-4000-8000-${String(store.rows.size + 1).padStart(12, '0')}`,
          ...overrides,
        }),
      );
      try {
        await service.extend(actorOf(ALICE), row.id, at);
        return 'allowed';
      } catch (error) {
        return (error as DatingRejectedError).details?.['reason'];
      }
    };
    expect(await refusal({ firstMessageAt: NOW })).toBe('already_moved');
    expect(await refusal({ pausedAt: NOW })).toBe('paused');
    expect(await refusal({ status: 'expired' })).toBe('not_active');
    expect(await refusal({ status: 'unmatched', unmatchedBy: BOB, unmatchedAt: NOW })).toBe(
      'not_active',
    );
  });

  it('settles a deadline the job has not reached yet, then refuses as expired', async () => {
    config.set('match.extend_limit', 'global', 3);
    const row = store.seed(matchRow({ createdAt: NOW }));
    const late = new Date(row.expiresAt.getTime() + 1);
    await expect(service.extend(actorOf(ALICE), row.id, late)).rejects.toMatchObject({
      details: { reason: 'expired' },
    });
    expect(store.statusOf(row.id)).toBe('expired');
    expect(events.changes()).toEqual(['expired']);
  });

  it('is 404 for somebody who is not a party', async () => {
    config.set('match.extend_limit', 'global', 3);
    const row = store.seed(matchRow());
    await expect(service.extend(actorOf(CARA), row.id, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });
});

describe('the due jobs', () => {
  it('expire acts only on the instant it was scheduled for, and only on a running window', async () => {
    const row = store.seed(matchRow({ createdAt: NOW }));
    const expiresAt = row.expiresAt.toISOString();
    const due = new Date(row.expiresAt.getTime() + 1);

    expect(
      await service.expire({ matchId: row.id, expiresAt: '2026-01-01T00:00:00.000Z' }, due),
    ).toBe('skipped_stale');
    expect(await service.expire({ matchId: row.id, expiresAt }, NOW)).toBe('skipped_stale');
    expect(await service.expire({ matchId: 'missing', expiresAt }, due)).toBe('skipped_missing');

    expect(await service.expire({ matchId: row.id, expiresAt }, due)).toBe('done');
    expect(store.rows.get(row.id)).toMatchObject({ status: 'expired', expiredAt: due });
    expect(events.updated).toEqual([{ matchId: row.id, change: 'expired', actorId: null }]);

    expect(await service.expire({ matchId: row.id, expiresAt }, due)).toBe('skipped_stale');
  });

  it('a window somebody wrote to, or that is paused, never expires', async () => {
    const moved = store.seed(
      matchRow({ id: '99999999-0000-4000-8000-000000000011', firstMessageAt: NOW }),
    );
    const paused = store.seed(
      matchRow({ id: '99999999-0000-4000-8000-000000000012', pausedAt: NOW }),
    );
    const due = new Date(moved.expiresAt.getTime() + 1);
    expect(
      await service.expire({ matchId: moved.id, expiresAt: moved.expiresAt.toISOString() }, due),
    ).toBe('skipped_stale');
    expect(
      await service.expire({ matchId: paused.id, expiresAt: paused.expiresAt.toISOString() }, due),
    ).toBe('skipped_stale');
  });

  it('the expiring notice goes to the one person the job names, once, and never after a move', async () => {
    const row = store.seed(matchRow({ createdAt: NOW, firstMover: ALICE }));
    const job = { matchId: row.id, expiresAt: row.expiresAt.toISOString(), userId: BOB };
    const at = new Date(NOW.getTime() + 22 * HOUR);

    expect(await service.remindExpiring(job, at)).toBe('sent');
    expect(notifications.triggered).toHaveLength(1);
    expect(notifications.triggered[0]).toMatchObject({
      templateKey: 'dating.match_expiring',
      recipients: [{ userId: BOB }],
      variables: { matchId: row.id, hoursLeft: 2, youMoveFirst: false },
    });

    await service.recordFirstMove(row.conversationId as string, ALICE, at);
    expect(await service.remindExpiring(job, at)).toBe('skipped_stale');
    expect(await service.remindExpiring({ ...job, userId: CARA }, at)).toBe('skipped_stale');
  });
});

describe('rematch', () => {
  it('reopens an expired match with a fresh window, the chat back and both told again', async () => {
    const row = store.seed(matchRow({ status: 'expired', expiredAt: NOW, extendCount: 2 }));
    const at = new Date(NOW.getTime() + 5 * HOUR);

    const view = await service.rematch(actorOf(BOB), row.id, at);
    expect(view).toMatchObject({ status: 'active', rematch: { count: 1 } });
    expect(Date.parse(view.expiresAt)).toBe(at.getTime() + 24 * HOUR);
    expect(store.rows.get(row.id)).toMatchObject({
      status: 'active',
      extendCount: 0,
      rematchCount: 1,
      expiredAt: null,
      pausedAt: null,
    });
    expect(chats.reopened).toEqual([row.id]);
    expect(queues.added.map((job) => job.name)).toEqual(['match-expire']);
    expect(events.changes()).toEqual(['rematched']);
    expect(notifications.keys()).toEqual([
      `dating-new-match:${row.id}:1:${ALICE}`,
      `dating-new-match:${row.id}:1:${BOB}`,
    ]);
  });

  it('refuses an active match and an unmatched pair', async () => {
    const active = store.seed(matchRow({ id: '99999999-0000-4000-8000-000000000021' }));
    const ended = store.seed(
      matchRow({
        id: '99999999-0000-4000-8000-000000000022',
        status: 'unmatched',
        unmatchedBy: BOB,
        unmatchedAt: NOW,
      }),
    );
    await expect(service.rematch(actorOf(ALICE), active.id, NOW)).rejects.toMatchObject({
      details: { reason: 'not_expired' },
    });
    await expect(service.rematch(actorOf(ALICE), ended.id, NOW)).rejects.toMatchObject({
      details: { reason: 'unmatched' },
    });
  });

  it('settles a lapsed deadline first, so a rematch right after expiry needs no job', async () => {
    const row = store.seed(matchRow({ createdAt: NOW }));
    const late = new Date(row.expiresAt.getTime() + HOUR);
    const view = await service.rematch(actorOf(ALICE), row.id, late);
    expect(view.status).toBe('active');
    expect(events.changes()).toEqual(['expired', 'rematched']);
  });
});

describe('unmatch', () => {
  it('ends the match, hides the chat, removes the mirrors and files the report after commit', async () => {
    const row = store.seed(matchRow());
    const result = await service.unmatch(
      actorOf(ALICE),
      row.id,
      { report: { reason: 'harassment', note: 'kept asking for my address' } },
      NOW,
    );

    expect(result).toEqual({ matchId: row.id, unmatchedAt: NOW.toISOString(), reported: true });
    expect(store.rows.get(row.id)).toMatchObject({
      status: 'unmatched',
      unmatchedBy: ALICE,
      unmatchedAt: NOW,
    });
    expect(chats.hidden).toEqual([row.id]);
    expect(queues.removed).toHaveLength(3);
    expect(events.updated).toEqual([{ matchId: row.id, change: 'unmatched', actorId: ALICE }]);
    expect(trust.filed).toEqual([
      {
        reporterId: ALICE,
        input: {
          entityType: 'user',
          entityId: BOB,
          reason: 'harassment',
          note: 'kept asking for my address',
        },
      },
    ]);
  });

  it('stands when trust cannot take the report, and says so', async () => {
    trust.fail = true;
    const row = store.seed(matchRow());
    const result = await service.unmatch(actorOf(BOB), row.id, { report: { reason: 'spam' } }, NOW);
    expect(result.reported).toBe(false);
    expect(store.statusOf(row.id)).toBe('unmatched');
  });

  it('is idempotent, and a second caller files no report on a decision that was not theirs', async () => {
    const row = store.seed(matchRow());
    await service.unmatch(actorOf(ALICE), row.id, {}, NOW);
    const again = await service.unmatch(actorOf(BOB), row.id, { report: { reason: 'spam' } }, NOW);
    expect(again.reported).toBe(false);
    expect(chats.hidden).toEqual([row.id]);
    expect(trust.filed).toEqual([]);
    expect(events.changes()).toEqual(['unmatched']);
  });

  it('a chat that could not be hidden does not undo the unmatch', async () => {
    chats.failHide = true;
    const row = store.seed(matchRow());
    await service.unmatch(actorOf(ALICE), row.id, {}, NOW);
    expect(store.statusOf(row.id)).toBe('unmatched');
  });
});

describe('Date Mode off pauses, on resumes', () => {
  it('pauses every running window of the person and the mirror then skips', async () => {
    const running = store.seed(
      matchRow({ id: '99999999-0000-4000-8000-000000000031', createdAt: NOW }),
    );
    const moved = store.seed(
      matchRow({ id: '99999999-0000-4000-8000-000000000032', userB: CARA, firstMessageAt: NOW }),
    );
    const at = new Date(NOW.getTime() + 3 * HOUR);

    expect(await service.pauseFor(ALICE, at)).toBe(1);
    expect(store.rows.get(running.id)?.pausedAt).toEqual(at);
    expect(store.rows.get(moved.id)?.pausedAt).toBeNull();
    expect(events.changes()).toEqual(['paused']);

    expect(await service.pauseFor(ALICE, at)).toBe(0);
    expect(
      await service.expire(
        { matchId: running.id, expiresAt: running.expiresAt.toISOString() },
        new Date(running.expiresAt.getTime() + 1),
      ),
    ).toBe('skipped_stale');
  });

  it('does nothing when dating.mode_off_effects says timers keep running', async () => {
    config.set('dating.mode_off_effects', 'global', {
      hiddenFromCandidates: true,
      pauseMatchTimers: false,
      chatsReadable: true,
      chatsWritable: false,
    });
    store.seed(matchRow({ createdAt: NOW }));
    expect(await service.pauseFor(ALICE, NOW)).toBe(0);
  });

  it('resumes by exactly the pause, only when the other person is on, and reschedules', async () => {
    const row = store.seed(matchRow({ createdAt: NOW }));
    const pausedAt = new Date(NOW.getTime() + 2 * HOUR);
    await service.pauseFor(ALICE, pausedAt);

    profiles.matchFacts.set(BOB, facts(BOB, { gender: 'man', datingEnabled: false }));
    expect(await service.resumeFor(ALICE, new Date(NOW.getTime() + 5 * HOUR))).toBe(0);
    expect(store.rows.get(row.id)?.pausedAt).toEqual(pausedAt);

    profiles.matchFacts.set(BOB, facts(BOB, { gender: 'man' }));
    const resumedAt = new Date(NOW.getTime() + 5 * HOUR);
    expect(await service.resumeFor(ALICE, resumedAt)).toBe(1);
    expect(store.rows.get(row.id)).toMatchObject({
      pausedAt: null,
      expiresAt: new Date(row.expiresAt.getTime() + 3 * HOUR),
    });
    expect(queues.added.map((job) => [job.name, job.options['delay']])).toEqual([
      ['match-expire', 24 * HOUR - 5 * HOUR + 3 * HOUR],
    ]);
    expect(events.changes()).toEqual(['paused', 'resumed']);
    expect(await service.resumeFor(ALICE, resumedAt)).toBe(0);
  });
});

/*
 * P71 · `DATE-7`: Snooze is timer exclusion whatever `mode_off_effects` says,
 * and a paused window resumes only when both people are in Date Mode and
 * neither is snoozed — whichever lifts last is what resumes it. A snooze pause
 * keeps the chat writable ("keep chats"), and the other person sees Away.
 */
describe('Snooze pauses, waking resumes, chats stay open', () => {
  it('pauses on a snooze even where Date Mode off would not', async () => {
    config.set('dating.mode_off_effects', 'global', {
      hiddenFromCandidates: true,
      pauseMatchTimers: false,
      chatsReadable: true,
      chatsWritable: false,
    });
    store.seed(matchRow({ createdAt: NOW }));
    expect(await service.pauseFor(ALICE, NOW)).toBe(0);
    expect(await service.pauseFor(ALICE, NOW, 'snooze')).toBe(1);
  });

  it('resumes only when neither person is snoozed, the actor included', async () => {
    const row = store.seed(matchRow({ createdAt: NOW }));
    const pausedAt = new Date(NOW.getTime() + HOUR);
    visibility.snooze(ALICE, pausedAt, null);
    await service.pauseFor(ALICE, pausedAt, 'snooze');

    // Date Mode turned on while still snoozed: nothing resumes.
    expect(await service.resumeFor(ALICE, new Date(NOW.getTime() + 2 * HOUR))).toBe(0);
    // The other person is snoozed: ALICE waking resumes nothing either.
    visibility.snooze(BOB, NOW, null);
    await visibility.clearSnooze(null, ALICE);
    expect(await service.resumeFor(ALICE, new Date(NOW.getTime() + 2 * HOUR))).toBe(0);
    // BOB wakes: BOB's wake resumes it, by exactly the pause.
    await visibility.clearSnooze(null, BOB);
    const at = new Date(NOW.getTime() + 4 * HOUR);
    expect(await service.resumeFor(BOB, at)).toBe(1);
    expect(store.rows.get(row.id)).toMatchObject({
      pausedAt: null,
      expiresAt: new Date(row.expiresAt.getTime() + 3 * HOUR),
    });
  });

  it('a lapsed timed snooze no longer holds the timer, before any job runs', async () => {
    store.seed(matchRow({ createdAt: NOW }));
    visibility.snooze(ALICE, NOW, new Date(NOW.getTime() + HOUR));
    await service.pauseFor(ALICE, NOW, 'snooze');
    expect(await service.resumeFor(ALICE, new Date(NOW.getTime() + 2 * HOUR))).toBe(1);
  });

  it('keeps a snooze-paused chat writable and shows the other person as Away', async () => {
    const row = store.seed(matchRow({ createdAt: NOW, firstMover: null }));
    const until = new Date(NOW.getTime() + 24 * HOUR);
    visibility.snooze(BOB, NOW, until, 'travelling');
    await service.pauseFor(BOB, NOW, 'snooze');

    const view = await service.get(actorOf(ALICE), row.id, NOW);
    expect(view.pausedAt).not.toBeNull();
    expect(view.chat).toEqual({ writable: true, lock: null });
    expect(view.counterpartAway).toEqual({ statusKey: 'travelling', until: until.toISOString() });
    // BOB sees no Away for ALICE, and nobody's Incognito is ever shown.
    visibility.incognito(ALICE);
    expect((await service.get(actorOf(BOB), row.id, NOW)).counterpartAway).toBeNull();
  });

  it('keeps the Date-Mode-off rule for a pause that is not a snooze', async () => {
    const row = store.seed(matchRow({ createdAt: NOW, firstMover: null }));
    await service.pauseFor(BOB, NOW);
    profiles.matchFacts.set(BOB, facts(BOB, { gender: 'man', datingEnabled: false }));
    const view = await service.get(actorOf(ALICE), row.id, NOW);
    expect(view.chat).toEqual({ writable: false, lock: 'mode_off' });
  });
});

describe('reading', () => {
  it('lists the viewer’s matches newest first with a cursor, and projects the lock they would hit', async () => {
    womanMovesFirst();
    const older = store.seed(
      matchRow({
        id: '99999999-0000-4000-8000-000000000041',
        createdAt: new Date(NOW.getTime() - HOUR),
        firstMover: ALICE,
      }),
    );
    const newer = store.seed(
      matchRow({ id: '99999999-0000-4000-8000-000000000042', userB: CARA, createdAt: NOW }),
    );
    store.seed(
      matchRow({
        id: '99999999-0000-4000-8000-000000000043',
        userA: BOB,
        userB: CARA,
        createdAt: new Date(NOW.getTime() - 2 * HOUR),
      }),
    );
    resolver.deny('dating.extend');

    const page = await service.list(actorOf(BOB), { limit: 1 }, NOW);
    expect(page.items.map((item) => item.id)).toEqual([older.id]);
    expect(page.nextCursor).not.toBeNull();
    expect(page.items[0]).toMatchObject({
      otherUserId: ALICE,
      firstMove: { mover: 'them', bypass: false, madeAt: null },
      chat: { writable: false, lock: 'first_move' },
      extend: { limit: null, allowed: false, reason: 'unconfigured' },
      rematch: { allowed: false, reason: 'not_expired' },
    });

    const alices = await service.list(actorOf(ALICE), { limit: 1 }, NOW);
    expect(alices.items.map((item) => item.id)).toEqual([newer.id]);
    expect(alices.nextCursor).not.toBeNull();
    const rest = await service.list(actorOf(ALICE), { limit: 1, cursor: alices.nextCursor }, NOW);
    expect(rest.items.map((item) => item.id)).toEqual([older.id]);
    expect(rest.items[0]?.firstMove.mover).toBe('you');
  });

  it('get is the viewer’s own side, and 404 for anybody else', async () => {
    const row = store.seed(matchRow());
    expect((await service.get(actorOf(ALICE), row.id, NOW)).otherUserId).toBe(BOB);
    await expect(service.get(actorOf(CARA), row.id, NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
    await expect(service.get(actorOf(ALICE), 'missing', NOW)).rejects.toMatchObject({
      reason: 'not_found',
    });
  });

  it('reads a lapsed deadline as expired before the job runs', async () => {
    const row = store.seed(matchRow({ createdAt: NOW }));
    const view = await service.get(actorOf(ALICE), row.id, new Date(row.expiresAt.getTime() + 1));
    expect(view.status).toBe('expired');
    expect(view.chat).toEqual({ writable: false, lock: 'expired' });
    expect(view.rematch).toMatchObject({ allowed: true });
    expect(store.statusOf(row.id)).toBe('active');
  });
});
