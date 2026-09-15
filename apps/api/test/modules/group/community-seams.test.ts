/**
 * P50's cross-module seams, one block each: `EARNED_BADGES` (profile),
 * `TRUST_REPORTS` (trust), `EVENT_CHATS` (social), `GroupSignalRegistry`
 * (group), the fixed-window posting limit (infra), and how a discussion refusal
 * becomes HTTP.
 */

import { HttpStatus } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { consumeFixedWindow } from '../../../src/infra/redis/fixed-window.js';
import { DiscussionRejectedError } from '../../../src/modules/group/discussions/discussion.service.js';
import { translateGroupError } from '../../../src/modules/group/group-errors.js';
import { GroupSignalRegistry } from '../../../src/modules/group/signals/group-signal.registry.js';
import { EarnedBadgesService } from '../../../src/modules/profile/badges/earned-badges.service.js';
import { EventChatsService } from '../../../src/modules/social/messaging/event-chats.service.js';
import { ReportRejectedError } from '../../../src/modules/trust/reports/report.service.js';
import { TrustReportsProvider } from '../../../src/modules/trust/reports/trust-reports.provider.js';
import { TrustReportRefusedError } from '../../../src/modules/trust/reports/trust-reports.port.js';
import { fakeRedis } from '../event/support/comment-fakes.js';

const USER = 'aaaaaaaa-0000-4000-8000-0000000000e1';
const ADMIN = 'aaaaaaaa-0000-4000-8000-0000000000e9';
const EVENT = 'eeeeeeee-0000-4000-8000-0000000000e1';

function badges(current: Record<string, unknown> | null) {
  const store = {
    badge: vi.fn(async () => current),
    grantBadge: vi.fn(async () => ({})),
    revokeBadge: vi.fn(async () => true),
  };
  const events = { publish: vi.fn(async () => undefined) };
  return { service: new EarnedBadgesService(store as never, events as never), store, events };
}

describe('EARNED_BADGES', () => {
  it('grants and revokes an earned badge with no actor, and announces it', async () => {
    const fresh = badges(null);
    expect(await fresh.service.setEarned(USER, 'super_organizer', true, 'score 86')).toBe(
      'granted',
    );
    expect(fresh.store.grantBadge).toHaveBeenCalledWith({
      userId: USER,
      badgeKey: 'super_organizer',
      reason: 'score 86',
      grantedBy: null,
    });
    expect(fresh.events.publish).toHaveBeenCalledWith({
      userId: USER,
      change: 'badge',
      subjectKey: 'super_organizer',
    });

    const held = badges({ status: 'active', grantedBy: null, revokedBy: null });
    expect(await held.service.setEarned(USER, 'super_organizer', false, 'score 60')).toBe(
      'revoked',
    );
    expect(held.store.revokeBadge).toHaveBeenCalledWith(USER, 'super_organizer', 'score 60', null);
  });

  it('never overrides a person: an admin grant stays, an admin revocation stays', async () => {
    const adminGranted = badges({ status: 'active', grantedBy: ADMIN, revokedBy: null });
    expect(await adminGranted.service.setEarned(USER, 'super_organizer', false, 'x')).toBe(
      'unchanged',
    );
    expect(adminGranted.store.revokeBadge).not.toHaveBeenCalled();

    const adminRevoked = badges({ status: 'revoked', grantedBy: null, revokedBy: ADMIN });
    expect(await adminRevoked.service.setEarned(USER, 'super_organizer', true, 'x')).toBe(
      'unchanged',
    );
    expect(adminRevoked.store.grantBadge).not.toHaveBeenCalled();

    const already = badges({ status: 'active', grantedBy: null, revokedBy: null });
    expect(await already.service.setEarned(USER, 'super_organizer', true, 'x')).toBe('unchanged');
  });

  it('refuses a badge that is not catalogued as earned', async () => {
    await expect(badges(null).service.setEarned(USER, 'id_verified', true, 'x')).rejects.toThrow(
      /not an earned badge/u,
    );
  });
});

describe('TRUST_REPORTS', () => {
  it('files through the intake and answers the case id', async () => {
    const reports = { file: vi.fn(async () => ({ id: 'r1', caseId: 'case-1' })) };
    const provider = new TrustReportsProvider(reports as never);
    expect(
      await provider.file(
        USER,
        { entityType: 'comment', entityId: EVENT, reason: 'spam' },
        { region: 'DE' },
      ),
    ).toEqual({ reportId: 'r1', caseId: 'case-1' });
    expect(reports.file).toHaveBeenCalledWith(
      USER,
      { entityType: 'comment', entityId: EVENT, reason: 'spam' },
      { region: 'DE' },
    );
  });

  it('turns trust’s own refusal into the port’s, and lets anything else through', async () => {
    const refusing = new TrustReportsProvider({
      file: vi.fn(async () => {
        throw new ReportRejectedError('rate_limited', 'Too many.');
      }),
    } as never);
    await expect(
      refusing.file(USER, { entityType: 'comment', entityId: EVENT, reason: 'x' }, {}),
    ).rejects.toMatchObject({
      name: 'TrustReportRefusedError',
      reason: 'rate_limited',
    });
    expect(new TrustReportRefusedError('self', 'm')).toBeInstanceOf(Error);

    const broken = new TrustReportsProvider({
      file: vi.fn(async () => Promise.reject(new Error('db down'))),
    } as never);
    await expect(
      broken.file(USER, { entityType: 'comment', entityId: EVENT, reason: 'x' }, {}),
    ).rejects.toThrow('db down');
  });
});

function chats(existing: { id: string; createdAt: Date; lastMessageAt: Date | null } | null) {
  const store = {
    findBySubject: vi.fn(async () => existing),
    create: vi.fn(async () => ({ id: 'conv-new' })),
    participantOf: vi.fn(async () => null as null | { leftAt: Date | null }),
    addParticipants: vi.fn(async () => undefined),
    rejoin: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
  const conversations = { leave: vi.fn(async () => undefined) };
  const messages = { dropBucket: vi.fn(async () => undefined) };
  const events = { conversationUpdated: vi.fn(async () => undefined) };
  const service = new EventChatsService(
    { transaction: async <T>(run: (m: unknown) => Promise<T>) => run({}) } as never,
    store as never,
    conversations as never,
    messages as never,
    events as never,
  );
  return { service, store, conversations, messages, events };
}

describe('EVENT_CHATS', () => {
  it('opens the event’s chat once, as an event conversation with nobody holding owner', async () => {
    const { service, store } = chats(null);
    expect(await service.join({ eventId: EVENT, title: 'Bake-off', userId: USER })).toEqual({
      conversationId: 'conv-new',
      created: true,
    });
    expect(store.create).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'event',
        subjectType: 'event',
        subjectId: EVENT,
        businessId: null,
        status: null,
      }),
      [{ userId: USER, role: 'member' }],
      expect.anything(),
    );
  });

  it('adds a newcomer, brings back somebody who left, and leaves a current member alone', async () => {
    const { service, store } = chats({ id: 'conv-1', createdAt: new Date(), lastMessageAt: null });
    expect(await service.join({ eventId: EVENT, title: 't', userId: USER })).toEqual({
      conversationId: 'conv-1',
      created: false,
    });
    expect(store.addParticipants).toHaveBeenCalledWith('conv-1', [
      { userId: USER, role: 'member' },
    ]);

    store.participantOf.mockResolvedValueOnce({ leftAt: new Date() });
    await service.join({ eventId: EVENT, title: 't', userId: USER });
    expect(store.rejoin).toHaveBeenCalledWith('conv-1', USER);

    store.participantOf.mockResolvedValueOnce({ leftAt: null });
    store.addParticipants.mockClear();
    await service.join({ eventId: EVENT, title: 't', userId: USER });
    expect(store.addParticipants).not.toHaveBeenCalled();
  });

  it('joins the winner’s chat when the subject index refuses a concurrent open', async () => {
    const { service, store } = chats(null);
    store.findBySubject.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: 'conv-winner',
      createdAt: new Date(),
      lastMessageAt: null,
    } as never);
    store.create.mockRejectedValueOnce(
      Object.assign(new Error('duplicate key'), { code: '23505' }),
    );
    expect(await service.join({ eventId: EVENT, title: 't', userId: USER })).toEqual({
      conversationId: 'conv-winner',
      created: false,
    });
  });

  it('deletes every month of messages before the conversation, and removes a member through leave', async () => {
    const { service, store, messages, conversations } = chats({
      id: 'conv-1',
      createdAt: new Date('2026-06-15T00:00:00Z'),
      lastMessageAt: new Date('2026-08-02T00:00:00Z'),
    });
    expect(await service.deleteFor(EVENT)).toBe(true);
    expect(messages.dropBucket).toHaveBeenCalledTimes(3);
    expect(store.delete).toHaveBeenCalledWith('conv-1');

    store.participantOf.mockResolvedValueOnce({ leftAt: null });
    await service.remove(EVENT, USER);
    expect(conversations.leave).toHaveBeenCalledWith('conv-1', USER);

    expect(await chats(null).service.deleteFor(EVENT)).toBe(false);
  });
});

describe('GroupSignalRegistry', () => {
  it('sums every contributor, and refuses two with one name', async () => {
    const registry = new GroupSignalRegistry();
    registry.register({
      name: 'event',
      groupSignals: async () => ({ eventsPast: 3, eventsUpcoming: 1 }),
    });
    registry.register({ name: 'rsvp', groupSignals: async () => ({ attendance: 9 }) });
    registry.register({ name: 'group', organizerIds: async () => [USER, ADMIN] });
    expect(() => registry.register({ name: 'rsvp' })).toThrow(/already registered/u);

    expect(await registry.groupSignals(EVENT, new Date())).toEqual({
      eventsUpcoming: 1,
      eventsPast: 3,
      eventsCancelled: 0,
      attendance: 9,
    });
    expect(await registry.organizerIds()).toEqual([USER, ADMIN].toSorted());
    expect(registry.names()).toEqual(['event', 'group', 'rsvp']);
  });
});

describe('the posting limit', () => {
  it('allows up to the limit in a window, then refuses with the seconds left, and fails closed', async () => {
    const redis = fakeRedis();
    const now = Date.parse('2026-09-14T12:15:00Z');
    const input = { prefix: 'p', subject: USER, limit: 2, windowSeconds: 3_600, now };
    expect((await consumeFixedWindow(redis, input)).allowed).toBe(true);
    expect((await consumeFixedWindow(redis, input)).allowed).toBe(true);
    expect(await consumeFixedWindow(redis, input)).toEqual({
      allowed: false,
      retryAfterSeconds: 2_700,
      unavailable: false,
    });
    expect(redis.expire).toHaveBeenCalledTimes(1);

    expect(await consumeFixedWindow(fakeRedis({ broken: true }), input)).toEqual({
      allowed: false,
      retryAfterSeconds: 2_700,
      unavailable: true,
    });
  });
});

describe('discussion refusals as HTTP', () => {
  it.each([
    ['not_found', HttpStatus.NOT_FOUND],
    ['not_member', HttpStatus.FORBIDDEN],
    ['not_author', HttpStatus.FORBIDDEN],
    ['disabled', HttpStatus.FORBIDDEN],
    ['locked', HttpStatus.CONFLICT],
    ['illegal_transition', HttpStatus.CONFLICT],
    ['throttled', HttpStatus.TOO_MANY_REQUESTS],
    ['invalid', HttpStatus.BAD_REQUEST],
  ] as const)('%s → %i', async (reason, status) => {
    await expect(
      translateGroupError(async () => {
        throw new DiscussionRejectedError(reason, 'no');
      }),
    ).rejects.toMatchObject({ status });
  });
});
