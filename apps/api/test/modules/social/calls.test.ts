/**
 * `CallService` — TASK-104a (`SOC-3`): the geo deny, who may call whom, one
 * live call per person, the timers and every act a party can take.
 *
 * The store is an in-memory stand-in that keeps the table's rules (one row per
 * call, a duration computed from the answer); the SQL itself, the locks and
 * the race are `test/integration/calls.integration.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configKey, type ConfigKey } from '@jeiger/contracts';

import {
  CallRejectedError,
  translateCallError,
} from '../../../src/modules/social/calls/call-errors.js';
import {
  CallService,
  DURATION_LIMIT_JOB,
  RING_TIMEOUT_JOB,
  decodeCursor,
  encodeCursor,
} from '../../../src/modules/social/calls/call.service.js';
import type { CallMove, NewCall } from '../../../src/modules/social/calls/call.store.js';
import {
  RtcUnavailableError,
  type JitsiIssueInput,
} from '../../../src/modules/social/calls/jitsi-provider.js';
import { CallRow } from '../../../src/modules/social/entities/call.entity.js';
import { TrustReportRefusedError } from '../../../src/modules/trust/reports/trust-reports.port.js';

const CALLER = '11111111-1111-4111-8111-111111111111';
const CALLEE = '22222222-2222-4222-8222-222222222222';
const STRANGER = '33333333-3333-4333-8333-333333333333';
const CONVERSATION = '55555555-5555-4555-8555-555555555555';
const T0 = new Date('2026-10-03T12:00:00.000Z');

/* ------------------------------------------------------------------ fakes */

class FakeCallStore {
  rows: CallRow[] = [];
  quality = new Map<string, unknown>();

  async transaction<T>(work: (manager: never) => Promise<T>): Promise<T> {
    return work({} as never);
  }
  async lockPeople(): Promise<void> {}
  async find(id: string) {
    return this.rows.find((row) => row.id === id) ?? null;
  }
  async findForUpdate(_m: unknown, id: string) {
    return this.find(id);
  }
  async hasLiveCall(_m: unknown, userId: string) {
    return this.rows.some(
      (row) => row.status !== 'ended' && (row.callerId === userId || row.calleeId === userId),
    );
  }
  async liveCallsOf(_m: unknown, userId: string) {
    return this.rows.filter(
      (row) => row.status !== 'ended' && (row.callerId === userId || row.calleeId === userId),
    );
  }
  async placedSince(userId: string, since: Date) {
    return this.rows.filter((row) => row.callerId === userId && row.createdAt >= since).length;
  }
  async insert(_m: unknown, call: NewCall) {
    const row = Object.assign(new CallRow(), {
      id: call.id,
      conversationId: call.conversationId,
      callerId: call.callerId,
      calleeId: call.calleeId,
      media: call.media,
      provider: call.provider,
      callerCountry: call.callerCountry,
      ringExpiresAt: call.ringExpiresAt,
      status: call.busyAt === null ? 'ringing' : 'ended',
      endReason: call.busyAt === null ? null : 'busy',
      endedAt: call.busyAt,
      answeredAt: null,
      endsBy: null,
      durationSeconds: null,
      createdAt: clock.now,
      updatedAt: clock.now,
    });
    this.rows.push(row);
    return row;
  }
  async move(_m: unknown, call: CallRow, move: CallMove) {
    const row = this.rows.find((candidate) => candidate.id === call.id);
    if (row === undefined) throw new Error('gone');
    const answeredAt = move.answeredAt ?? row.answeredAt;
    Object.assign(row, {
      status: move.status,
      endReason: move.endReason ?? null,
      answeredAt,
      endsBy: move.endsBy ?? row.endsBy,
      endedAt: move.endedAt ?? null,
      durationSeconds:
        move.status === 'ended' && answeredAt !== null && move.endedAt !== undefined
          ? Math.round((move.endedAt.getTime() - answeredAt.getTime()) / 1000)
          : null,
      updatedAt: new Date(clock.now.getTime() + 1),
    });
    return Object.assign(new CallRow(), row);
  }
  async history(userId: string, limit: number, after?: { createdAt: Date; id: string }) {
    return this.rows
      .filter((row) => row.callerId === userId || row.calleeId === userId)
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
      .filter(
        (row) =>
          after === undefined ||
          row.createdAt < after.createdAt ||
          (row.createdAt.getTime() === after.createdAt.getTime() && row.id < after.id),
      )
      .slice(0, limit);
  }
  async upsertQuality(callId: string, userId: string, body: unknown) {
    this.quality.set(`${callId}:${userId}`, body);
  }
}

const clock = { now: T0 };

interface Setup {
  allowedCountries?: string[];
  kind?: string;
  participants?: string[];
  blocked?: boolean;
  restricted?: boolean;
  gated?: { allowed: boolean };
  calleeHasWritten?: boolean;
  config?: Partial<Record<ConfigKey, unknown>>;
  rtc?: 'ok' | 'unavailable';
}

function build(setup: Setup = {}) {
  const store = new FakeCallStore();
  const allowed = new Set(setup.allowedCountries ?? ['GB', 'IE']);
  const flags = {
    isOn: vi.fn(async (key: string, context: { country?: string }) => {
      expect(key).toBe('calls');
      return context.country !== undefined && allowed.has(context.country);
    }),
  };
  const participants = setup.participants ?? [CALLER, CALLEE];
  const conversation = {
    id: CONVERSATION,
    kind: setup.kind ?? 'direct',
    subjectType: null,
    subjectId: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
  };
  const conversations = {
    requireParticipant: vi.fn(async (_id: string, userId: string) => {
      if (!participants.includes(userId)) throw new Error('not_found');
      return { conversation, self: { userId } };
    }),
    activeParticipants: vi.fn(async () => participants.map((userId) => ({ userId }))),
  };
  const messages = {
    page: vi.fn(async () =>
      setup.calleeHasWritten === false
        ? [
            { senderId: CALLER, kind: 'text' },
            { senderId: CALLEE, kind: 'system' },
          ]
        : [{ senderId: CALLEE, kind: 'text' }],
    ),
  };
  const gates = {
    isGated: (kind: string) => kind === 'match',
    maySend: vi.fn(async () =>
      setup.gated?.allowed === false
        ? { allowed: false, reason: 'not_your_move' }
        : { allowed: true },
    ),
  };
  const graph = { isBlockedEitherWay: vi.fn(async () => setup.blocked === true) };
  const restrictions = { isRestricted: vi.fn(async () => setup.restricted === true) };
  const config = {
    get: vi.fn(async (key: ConfigKey) =>
      key in (setup.config ?? {}) ? setup.config?.[key] : configKey(key)?.default,
    ),
  };
  const jitsi = {
    issue: vi.fn(async (input: JitsiIssueInput) => {
      if (setup.rtc === 'unavailable')
        throw new RtcUnavailableError('Calls are not available right now.');
      const roomName = `jeiger-${input.callId}`;
      return {
        provider: 'jitsi' as const,
        session: {
          domain: 'meet.example.org',
          roomName,
          jwt: `token-for-${input.userId}`,
          url: `https://meet.example.org/${roomName}?jwt=token-for-${input.userId}`,
          p2p: false,
          startAudioOnly: input.media === 'audio',
        },
        expiresAt: input.until,
      };
    }),
    available: vi.fn(async () => setup.rtc !== 'unavailable'),
  };
  const events = { callUpdated: vi.fn(async () => undefined) };
  const queues = { add: vi.fn(async () => undefined) };
  const reports = { file: vi.fn(async () => ({ reportId: 'r-1', caseId: 'case-1' })) };

  const service = new CallService(
    store as never,
    conversations as never,
    messages as never,
    gates as never,
    graph as never,
    restrictions as never,
    flags as never,
    config as never,
    jitsi as never,
    events as never,
    queues as never,
    reports as never,
    () => clock.now,
  );
  return { service, store, flags, jitsi, events, queues, reports, gates, messages };
}

const principal = (id: string) => ({ id, sessionId: `s-${id}` }) as never;
const from = (country?: string) =>
  ({ flags: country === undefined ? {} : { country }, config: {}, entitlement: {} }) as never;

async function refusal(work: Promise<unknown>): Promise<{ reason: string; details?: unknown }> {
  try {
    await work;
  } catch (error) {
    if (error instanceof CallRejectedError) return { reason: error.reason, details: error.details };
    throw error;
  }
  throw new Error('expected a refusal');
}

beforeEach(() => {
  clock.now = T0;
});

/* ------------------------------------------------------------------ geo */

describe('geo availability — the calls flag, asked for each party where they are', () => {
  it('refuses a caller in a country the flag does not target, before anything is written or issued', async () => {
    const { service, store, jitsi, flags, events } = build({ allowedCountries: ['GB'] });

    expect(
      await refusal(service.start(principal(CALLER), CONVERSATION, 'audio', from('FR'))),
    ).toEqual({
      reason: 'flag',
      details: undefined,
    });
    expect(flags.isOn).toHaveBeenCalledWith('calls', { country: 'FR', userId: CALLER });
    expect(store.rows).toEqual([]);
    expect(jitsi.issue).not.toHaveBeenCalled();
    expect(events.callUpdated).not.toHaveBeenCalled();
  });

  it('refuses a caller whose country the edge did not send — deny by default', async () => {
    const { service, store } = build();
    expect(
      (await refusal(service.start(principal(CALLER), CONVERSATION, 'audio', from()))).reason,
    ).toBe('flag');
    expect(store.rows).toEqual([]);
  });

  it('answers 403 { reason: flag } on the wire', async () => {
    const { service } = build({ allowedCountries: ['GB'] });
    await expect(
      translateCallError(async () =>
        service.start(principal(CALLER), CONVERSATION, 'audio', from('FR')),
      ),
    ).rejects.toMatchObject({ status: 403, response: { reason: 'flag' } });
  });

  it('judges the callee where the callee is: an answer from an untargeted country is refused and the call keeps ringing', async () => {
    const { service, store } = build({ allowedCountries: ['GB'] });
    const session = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));

    expect(
      (await refusal(service.accept(principal(CALLEE), session.call.id, from('FR')))).reason,
    ).toBe('flag');
    expect(store.rows[0]?.status).toBe('ringing');

    const answered = await service.accept(principal(CALLEE), session.call.id, from('GB'));
    expect(answered.call.status).toBe('active');
  });

  it('reports where calling is unavailable, and why', async () => {
    expect(
      await build({ allowedCountries: ['GB'] }).service.availability(principal(CALLER), from('FR')),
    ).toMatchObject({
      available: false,
      reason: 'flag',
    });
    expect(
      await build({ rtc: 'unavailable' }).service.availability(principal(CALLER), from('GB')),
    ).toMatchObject({
      available: false,
      reason: 'rtc_unavailable',
    });
    expect(await build().service.availability(principal(CALLER), from('GB'))).toEqual({
      available: true,
      reason: null,
      video: true,
      limits: { ringTimeoutSeconds: 45, maxDurationMinutes: 60, perDay: null, usedToday: 0 },
    });
  });
});

/* ------------------------------------------------------------- placing */

describe('placing a call', () => {
  it('rings: a row, a Jitsi room named for the call, the event and the ring timeout', async () => {
    const { service, store, events, queues, jitsi } = build();
    const session = await service.start(principal(CALLER), CONVERSATION, 'video', from('GB'));

    expect(session.call).toMatchObject({
      callerId: CALLER,
      calleeId: CALLEE,
      media: 'video',
      status: 'ringing',
      ringExpiresAt: '2026-10-03T12:00:45.000Z',
    });
    // The token names the room of the very row that was written, and lasts the ring plus the cap.
    expect(session.jitsi.roomName).toBe(`jeiger-${session.call.id}`);
    expect(store.rows[0]?.id).toBe(session.call.id);
    expect(jitsi.issue).toHaveBeenCalledWith({
      callId: session.call.id,
      userId: CALLER,
      media: 'video',
      until: new Date(T0.getTime() + 45_000 + 3_600_000),
    });
    expect(session.credentialsExpireAt).toBe('2026-10-03T13:00:45.000Z');
    expect(store.rows[0]?.callerCountry).toBe('GB');
    expect(events.callUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'ringing', actorId: CALLER, media: 'video' }),
    );
    expect(queues.add).toHaveBeenCalledWith(
      'calls',
      RING_TIMEOUT_JOB,
      { callId: session.call.id },
      { idempotencyKey: `call:${session.call.id}:${RING_TIMEOUT_JOB}`, delay: 45_000 },
    );
  });

  it('gives the callee a token for the same room, lasting exactly as long as the call may', async () => {
    const { service, jitsi } = build();
    const ring = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    clock.now = new Date(T0.getTime() + 5_000);
    const answer = await service.accept(principal(CALLEE), ring.call.id, from('GB'));

    expect(answer.jitsi.roomName).toBe(ring.jitsi.roomName);
    expect(answer.jitsi.startAudioOnly).toBe(true);
    expect(jitsi.issue).toHaveBeenLastCalledWith({
      callId: ring.call.id,
      userId: CALLEE,
      media: 'audio',
      until: new Date(T0.getTime() + 5_000 + 3_600_000),
    });
    expect(answer.credentialsExpireAt).toBe(answer.call.endsBy);
  });

  it('signs no token for an accept that is refused', async () => {
    const { service, jitsi } = build();
    const ring = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    jitsi.issue.mockClear();
    expect(
      (await refusal(service.accept(principal(STRANGER), ring.call.id, from('GB')))).reason,
    ).toBe('not_found');
    expect(jitsi.issue).not.toHaveBeenCalled();
  });

  it.each([
    ['not in the conversation', { participants: [CALLEE, STRANGER] }, 'not_found'],
    ['a group thread', { kind: 'group' }, 'not_callable'],
    ['a business thread', { kind: 'user_business' }, 'not_callable'],
    ['three people', { participants: [CALLER, CALLEE, STRANGER] }, 'not_callable'],
    ['restricted from messaging', { restricted: true }, 'restricted'],
    ['blocked either way', { blocked: true }, 'blocked'],
    ['a match whose owner says not yet', { kind: 'match', gated: { allowed: false } }, 'locked'],
    ['the callee never wrote', { calleeHasWritten: false }, 'no_reply'],
    ['no relay provider', { rtc: 'unavailable' as const }, 'rtc_unavailable'],
  ])('refuses when %s, and writes nothing', async (_label, setup, reason) => {
    const { service, store, events } = build(setup);
    expect(
      (await refusal(service.start(principal(CALLER), CONVERSATION, 'audio', from('GB')))).reason,
    ).toBe(reason);
    expect(store.rows).toEqual([]);
    expect(events.callUpdated).not.toHaveBeenCalled();
  });

  it('places a match call when the owner allows it, and asks it on every press', async () => {
    const { service, gates } = build({ kind: 'match' });
    await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    expect(gates.maySend).toHaveBeenCalledTimes(1);
  });

  it('lets a stranger be rung when require-reply is off', async () => {
    const { service } = build({
      calleeHasWritten: false,
      config: { 'calls.require_reply': false },
    });
    expect(
      (await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'))).call.status,
    ).toBe('ringing');
  });

  it('refuses video where the region allows voice only', async () => {
    const limits = { ...(configKey('calls.limits')?.default as object), video: false };
    const { service } = build({ config: { 'calls.limits': limits } });
    expect(
      (await refusal(service.start(principal(CALLER), CONVERSATION, 'video', from('GB')))).reason,
    ).toBe('video_off');
    expect(
      (await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'))).call.media,
    ).toBe('audio');
  });

  it('counts calls placed per UTC day, and says when the allowance comes back', async () => {
    const limits = { ...(configKey('calls.limits')?.default as object), perDay: 1 };
    const { service, store } = build({ config: { 'calls.limits': limits } });
    const first = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    await service.end(principal(CALLER), first.call.id);

    expect(
      await refusal(service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'))),
    ).toEqual({
      reason: 'quota',
      details: { resetsAt: '2026-10-04T00:00:00.000Z' },
    });
    expect(store.rows).toHaveLength(1);
  });

  it('refuses a caller already in a call', async () => {
    const { service, store } = build();
    await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    expect(
      (await refusal(service.start(principal(CALLER), CONVERSATION, 'audio', from('GB')))).reason,
    ).toBe('busy');
    expect(store.rows).toHaveLength(1);
  });

  it('records a call to somebody already in one as born ended and busy, with no ring', async () => {
    const { service, store, queues } = build();
    // The callee is ringing somebody else.
    store.rows.push(
      Object.assign(new CallRow(), {
        id: '99999999-9999-4999-8999-999999999999',
        conversationId: CONVERSATION,
        callerId: CALLEE,
        calleeId: STRANGER,
        media: 'audio',
        status: 'ringing',
        endReason: null,
        provider: 'jitsi',
        callerCountry: 'GB',
        ringExpiresAt: new Date(T0.getTime() + 30_000),
        answeredAt: null,
        endsBy: null,
        endedAt: null,
        durationSeconds: null,
        createdAt: T0,
        updatedAt: T0,
      }),
    );

    const session = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    expect(session.call).toMatchObject({ status: 'ended', endReason: 'busy', answeredAt: null });
    expect(queues.add).not.toHaveBeenCalled();
  });

  it('settles a caller’s own lapsed ring before deciding they are busy', async () => {
    const { service, store, events } = build();
    const stale = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    clock.now = new Date(T0.getTime() + 60_000);

    const fresh = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    expect(fresh.call.status).toBe('ringing');
    expect(store.rows.find((row) => row.id === stale.call.id)).toMatchObject({
      status: 'ended',
      endReason: 'missed',
      // Ended at its own instant, not when somebody noticed.
      endedAt: new Date(T0.getTime() + 45_000),
    });
    expect(events.callUpdated).toHaveBeenCalledWith(
      expect.objectContaining({ callId: stale.call.id, endReason: 'missed', actorId: null }),
    );
  });
});

/* ----------------------------------------------------------- answering */

describe('answering, declining, hanging up', () => {
  async function ringing(setup: Setup = {}) {
    const built = build(setup);
    const session = await built.service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    return { ...built, id: session.call.id };
  }

  it('answers: active, capped at the region’s maximum, the cap scheduled', async () => {
    const { service, queues, id } = await ringing();
    clock.now = new Date(T0.getTime() + 10_000);
    const session = await service.accept(principal(CALLEE), id, from('GB'));

    expect(session.call).toMatchObject({
      status: 'active',
      answeredAt: '2026-10-03T12:00:10.000Z',
      endsBy: '2026-10-03T13:00:10.000Z',
    });
    expect(queues.add).toHaveBeenLastCalledWith(
      'calls',
      DURATION_LIMIT_JOB,
      { callId: id },
      { idempotencyKey: `call:${id}:${DURATION_LIMIT_JOB}`, delay: 3_600_000 },
    );
  });

  it('lets only the callee answer or decline, and nobody outside the call see it', async () => {
    const { service, id } = await ringing();
    expect((await refusal(service.accept(principal(CALLER), id, from('GB')))).reason).toBe(
      'wrong_party',
    );
    expect((await refusal(service.decline(principal(CALLER), id))).reason).toBe('wrong_party');
    expect((await refusal(service.accept(principal(STRANGER), id, from('GB')))).reason).toBe(
      'not_found',
    );
    expect((await refusal(service.get(principal(STRANGER), id))).reason).toBe('not_found');
  });

  it('settles a lapsed ring before an answer, commits it, and refuses the answer', async () => {
    const { service, store, events, id } = await ringing();
    clock.now = new Date(T0.getTime() + 46_000);

    const refused = await refusal(service.accept(principal(CALLEE), id, from('GB')));
    expect(refused.reason).toBe('call_ended');
    expect(refused.details).toMatchObject({ call: { status: 'ended', endReason: 'missed' } });
    expect(store.rows[0]?.endReason).toBe('missed');
    expect(events.callUpdated).toHaveBeenLastCalledWith(
      expect.objectContaining({ endReason: 'missed', actorId: null }),
    );
  });

  it.each([
    ['the caller gives up', CALLER, 'end', 'cancelled'],
    ['the callee ends it', CALLEE, 'end', 'declined'],
    ['the callee declines', CALLEE, 'decline', 'declined'],
  ] as const)('ends a ringing call when %s', async (_label, who, act, endReason) => {
    const { service, id } = await ringing();
    const call =
      act === 'end'
        ? await service.end(principal(who), id)
        : await service.decline(principal(who), id);
    expect(call).toMatchObject({ status: 'ended', endReason, durationSeconds: null });
  });

  it('hangs up an answered call with its duration, and records a failed connection as failed', async () => {
    const { service, id } = await ringing();
    clock.now = new Date(T0.getTime() + 10_000);
    await service.accept(principal(CALLEE), id, from('GB'));
    clock.now = new Date(T0.getTime() + 130_000);
    expect(await service.end(principal(CALLER), id)).toMatchObject({
      status: 'ended',
      endReason: 'hung_up',
      durationSeconds: 120,
    });

    const second = await ringing();
    await second.service.accept(principal(CALLEE), second.id, from('GB'));
    expect((await second.service.end(principal(CALLEE), second.id, 'failed')).endReason).toBe(
      'failed',
    );
  });

  it('refuses to end a call twice, with the call as it stands', async () => {
    const { service, id } = await ringing();
    await service.end(principal(CALLER), id);
    const refused = await refusal(service.end(principal(CALLEE), id));
    expect(refused).toMatchObject({
      reason: 'call_ended',
      details: { call: { endReason: 'cancelled' } },
    });
  });

  it('never gates hanging up or declining on the flag — a switched-off region can still say no', async () => {
    const { service, flags, id } = await ringing({ allowedCountries: ['GB'] });
    flags.isOn.mockClear();
    await service.decline(principal(CALLEE), id);
    expect(flags.isOn).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------- timers */

describe('the timers', () => {
  it('does nothing when the job runs before its instant, or after the call moved on', async () => {
    const { service, store, events } = build();
    const session = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    events.callUpdated.mockClear();

    await service.settleTimer({ callId: session.call.id });
    expect(store.rows[0]?.status).toBe('ringing');

    await service.accept(principal(CALLEE), session.call.id, from('GB'));
    clock.now = new Date(T0.getTime() + 50_000);
    events.callUpdated.mockClear();
    await service.settleTimer({ callId: session.call.id });
    expect(store.rows[0]?.status).toBe('active');
    expect(events.callUpdated).not.toHaveBeenCalled();

    await service.settleTimer({ callId: '99999999-9999-4999-8999-999999999999' });
  });

  it('misses an unanswered ring and ends an answered call at its cap, each announced by the system', async () => {
    const { service, store, events } = build();
    const ring = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    clock.now = new Date(T0.getTime() + 45_000);
    await service.settleTimer({ callId: ring.call.id });
    expect(store.rows[0]).toMatchObject({ status: 'ended', endReason: 'missed' });
    expect(events.callUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ actorId: null }));

    const answered = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    await service.accept(principal(CALLEE), answered.call.id, from('GB'));
    clock.now = new Date(clock.now.getTime() + 3_600_000);
    await service.settleTimer({ callId: answered.call.id });
    expect(store.rows[1]).toMatchObject({
      status: 'ended',
      endReason: 'limit',
      durationSeconds: 3_600,
    });
  });

  it('shows a lapsed ring as missed to whoever reads it first', async () => {
    const { service } = build();
    const ring = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    clock.now = new Date(T0.getTime() + 90_000);
    expect(await service.get(principal(CALLEE), ring.call.id)).toMatchObject({
      status: 'ended',
      endReason: 'missed',
    });
  });
});

/* -------------------------------------------- reporting and measuring */

describe('reporting a call', () => {
  it('files a `call` case with trust and ends the call', async () => {
    const { service, reports } = build();
    const session = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    const result = await service.report(
      principal(CALLEE),
      session.call.id,
      { reason: 'harassment', note: 'shouting' },
      from('GB'),
    );
    expect(reports.file).toHaveBeenCalledWith(
      CALLEE,
      { entityType: 'call', entityId: session.call.id, reason: 'harassment', note: 'shouting' },
      {},
    );
    expect(result).toEqual({
      caseId: 'case-1',
      call: expect.objectContaining({ endReason: 'reported' }),
    });
  });

  it('still files a report after the call has ended, without moving it', async () => {
    const { service, events } = build({ allowedCountries: [] });
    const { service: placing, store } = build();
    const session = await placing.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    await placing.end(principal(CALLER), session.call.id);
    // The reporter's region has calls switched off: reporting is never gated.
    Object.assign(service, { store });
    const result = await service.report(
      principal(CALLEE),
      session.call.id,
      { reason: 'spam' },
      from('FR'),
    );
    expect(result.call.endReason).toBe('cancelled');
    expect(events.callUpdated).not.toHaveBeenCalled();
  });

  it('turns trust’s refusals into the call’s own', async () => {
    const { service, reports } = build();
    const session = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    reports.file.mockRejectedValueOnce(
      new TrustReportRefusedError('rate_limited', 'Too many reports today.'),
    );
    expect(
      (
        await refusal(
          service.report(principal(CALLEE), session.call.id, { reason: 'spam' }, from('GB')),
        )
      ).reason,
    ).toBe('throttled');
    reports.file.mockRejectedValueOnce(
      new TrustReportRefusedError('note_required', 'Say what happened.'),
    );
    expect(
      await refusal(
        service.report(principal(CALLEE), session.call.id, { reason: 'other' }, from('GB')),
      ),
    ).toMatchObject({
      reason: 'invalid',
      details: { fieldErrors: [{ field: 'note', code: 'note_required' }] },
    });
  });
});

describe('measuring a call', () => {
  it('takes a party’s measurement of an answered call only', async () => {
    const { service, store } = build();
    const session = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
    expect(
      (await refusal(service.reportQuality(principal(CALLER), session.call.id, { rttMs: 80 })))
        .reason,
    ).toBe('not_active');
    await service.accept(principal(CALLEE), session.call.id, from('GB'));
    await service.reportQuality(principal(CALLER), session.call.id, { rttMs: 80, relayed: true });
    expect(store.quality.get(`${session.call.id}:${CALLER}`)).toEqual({ rttMs: 80, relayed: true });
    expect(
      (await refusal(service.reportQuality(principal(STRANGER), session.call.id, {}))).reason,
    ).toBe('not_found');
  });
});

describe('history', () => {
  it('pages a person’s calls newest first with an opaque cursor', async () => {
    const { service } = build();
    for (let minute = 0; minute < 3; minute += 1) {
      clock.now = new Date(T0.getTime() + minute * 60_000);
      // eslint-disable-next-line no-await-in-loop -- each call must end before the next can ring
      const session = await service.start(principal(CALLER), CONVERSATION, 'audio', from('GB'));
      // eslint-disable-next-line no-await-in-loop
      await service.end(principal(CALLER), session.call.id);
    }
    const first = await service.history(principal(CALLEE), 2);
    expect(first.items.map((item) => item.startedAt)).toEqual([
      '2026-10-03T12:02:00.000Z',
      '2026-10-03T12:01:00.000Z',
    ]);
    const second = await service.history(principal(CALLEE), 2, first.nextCursor ?? undefined);
    expect(second.items.map((item) => item.startedAt)).toEqual(['2026-10-03T12:00:00.000Z']);
    expect(second.nextCursor).toBeNull();
    expect((await service.history(principal(STRANGER), 10)).items).toEqual([]);
  });

  it('reads a cursor it did not write as the first page', () => {
    expect(decodeCursor('garbage')).toBeUndefined();
    expect(decodeCursor(undefined)).toBeUndefined();
    const cursor = encodeCursor({ createdAt: T0, id: CONVERSATION });
    expect(decodeCursor(cursor)).toEqual({ createdAt: T0, id: CONVERSATION });
  });
});
