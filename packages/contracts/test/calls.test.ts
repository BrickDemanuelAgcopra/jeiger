import { describe, expect, it } from 'vitest';

import {
  CALL_ACTS,
  CALL_END_REASONS,
  CALL_REFUSALS,
  CALL_STATUSES,
  CallJitsiSettingsSchema,
  CallLimitsSchema,
  CallQualityBodySchema,
  JitsiDomainSchema,
  JitsiSessionSchema,
  callCounterpartOf,
  callHistoryEntryOf,
  callPhaseOf,
  callQualityOf,
  callRefusalOf,
  callRoleOf,
  callTransition,
  configKey,
  formatCallDuration,
  jitsiRoomName,
  jitsiRoomUrl,
  lapsedAct,
  type Call,
  type CallAct,
  type CallActor,
  type CallEndReason,
  type CallOutcome,
  type CallMachineState,
  type CallStatus,
} from '../src/index.js';

const NOW = new Date('2026-10-03T12:00:00.000Z');
const LATER = new Date('2026-10-03T13:00:00.000Z');

function state(status: CallStatus, overrides: Partial<CallMachineState> = {}): CallMachineState {
  return {
    status,
    ringExpiresAt: new Date(NOW.getTime() + 45_000),
    endsBy: status === 'active' ? new Date(NOW.getTime() + 3_600_000) : null,
    ...overrides,
  };
}

/** The whole table, written out once: [status, act, actor] → outcome. */
const EXPECTED: Record<CallStatus, Record<CallAct, Record<CallActor, string>>> = {
  ringing: {
    accept: { caller: 'wrong_party', callee: 'active', system: 'wrong_party' },
    decline: { caller: 'wrong_party', callee: 'ended:declined', system: 'wrong_party' },
    end: { caller: 'ended:cancelled', callee: 'ended:declined', system: 'wrong_party' },
    fail: { caller: 'not_active', callee: 'not_active', system: 'wrong_party' },
    report: { caller: 'ended:reported', callee: 'ended:reported', system: 'wrong_party' },
    ring_timeout: { caller: 'wrong_party', callee: 'wrong_party', system: 'not_due' },
    duration_limit: { caller: 'wrong_party', callee: 'wrong_party', system: 'not_active' },
  },
  active: {
    accept: { caller: 'wrong_party', callee: 'not_ringing', system: 'wrong_party' },
    decline: { caller: 'wrong_party', callee: 'not_ringing', system: 'wrong_party' },
    end: { caller: 'ended:hung_up', callee: 'ended:hung_up', system: 'wrong_party' },
    fail: { caller: 'ended:failed', callee: 'ended:failed', system: 'wrong_party' },
    report: { caller: 'ended:reported', callee: 'ended:reported', system: 'wrong_party' },
    ring_timeout: { caller: 'wrong_party', callee: 'wrong_party', system: 'not_ringing' },
    duration_limit: { caller: 'wrong_party', callee: 'wrong_party', system: 'not_due' },
  },
  ended: {
    accept: { caller: 'call_ended', callee: 'call_ended', system: 'call_ended' },
    decline: { caller: 'call_ended', callee: 'call_ended', system: 'call_ended' },
    end: { caller: 'call_ended', callee: 'call_ended', system: 'call_ended' },
    fail: { caller: 'call_ended', callee: 'call_ended', system: 'call_ended' },
    report: { caller: 'unchanged', callee: 'unchanged', system: 'call_ended' },
    ring_timeout: { caller: 'call_ended', callee: 'call_ended', system: 'call_ended' },
    duration_limit: { caller: 'call_ended', callee: 'call_ended', system: 'call_ended' },
  },
};

function outcome(result: ReturnType<typeof callTransition>): string {
  if (!result.ok) return result.refusal;
  return result.status === 'ended' ? `ended:${result.endReason}` : result.status;
}

describe('callTransition', () => {
  const ACTORS: CallActor[] = ['caller', 'callee', 'system'];
  const rows = CALL_STATUSES.flatMap((status) =>
    CALL_ACTS.flatMap((act) => ACTORS.map((actor) => [status, act, actor] as const)),
  );

  it.each(rows)('%s · %s by %s', (status, act, actor) => {
    expect(outcome(callTransition(state(status), act, actor, NOW))).toBe(
      EXPECTED[status][act][actor],
    );
  });

  it('times a ring out only once its instant has passed', () => {
    const ringing = state('ringing');
    expect(outcome(callTransition(ringing, 'ring_timeout', 'system', NOW))).toBe('not_due');
    expect(outcome(callTransition(ringing, 'ring_timeout', 'system', ringing.ringExpiresAt))).toBe(
      'ended:missed',
    );
  });

  it('ends an answered call at its cap, and not a moment before', () => {
    const active = state('active');
    expect(outcome(callTransition(active, 'duration_limit', 'system', NOW))).toBe('not_due');
    expect(outcome(callTransition(active, 'duration_limit', 'system', LATER))).toBe('ended:limit');
  });
});

describe('lapsedAct', () => {
  it('names the timer that is already due, and nothing otherwise', () => {
    expect(lapsedAct(state('ringing'), NOW)).toBeNull();
    expect(lapsedAct(state('ringing'), LATER)).toBe('ring_timeout');
    expect(lapsedAct(state('active'), NOW)).toBeNull();
    expect(lapsedAct(state('active'), LATER)).toBe('duration_limit');
    expect(lapsedAct(state('ended'), LATER)).toBeNull();
  });
});
describe('the Jitsi room', () => {
  const CALL_ID = '6c1f3a0e-8a52-4c54-9a4e-2f7e5f5f1a01';

  it('names one room per call', () => {
    expect(jitsiRoomName(CALL_ID)).toBe(`jeiger-${CALL_ID}`);
  });

  it('carries the token as the jwt parameter and the call’s configuration in the fragment', () => {
    const url = new URL(
      jitsiRoomUrl({
        domain: 'meet.example.org',
        roomName: jitsiRoomName(CALL_ID),
        jwt: 'header.payload.signature',
        p2p: false,
        startAudioOnly: true,
      }),
    );
    expect(url.origin).toBe('https://meet.example.org');
    expect(url.pathname).toBe(`/jeiger-${CALL_ID}`);
    expect(url.searchParams.get('jwt')).toBe('header.payload.signature');
    expect(url.hash).toBe(
      '#config.p2p.enabled=false&config.startWithVideoMuted=true&config.prejoinConfig.enabled=false',
    );
  });

  it('accepts a bare lowercase hostname only', () => {
    expect(JitsiDomainSchema.safeParse('meet.example.org').success).toBe(true);
    for (const bad of [
      'https://meet.example.org',
      'meet.example.org/room',
      'meet.example.org:8443',
      'Meet.Example.org',
      'localhost',
    ]) {
      expect(JitsiDomainSchema.safeParse(bad).success, bad).toBe(false);
    }
  });

  it('validates a session the API answers', () => {
    const session = {
      domain: 'meet.example.org',
      roomName: jitsiRoomName(CALL_ID),
      jwt: 'a.b.c',
      url: `https://meet.example.org/jeiger-${CALL_ID}?jwt=a.b.c`,
      p2p: false,
      startAudioOnly: false,
    };
    expect(JitsiSessionSchema.safeParse(session).success).toBe(true);
    expect(JitsiSessionSchema.safeParse({ ...session, roomName: 'lobby' }).success).toBe(false);
  });
});

describe('the config shapes', () => {
  it('ships every calls.* default valid, with no provider, no Jitsi and relay-only on', () => {
    for (const key of [
      'calls.limits',
      'calls.rtc_provider',
      'calls.jitsi',
      'calls.relay_only',
      'calls.conversation_kinds',
      'calls.require_reply',
    ]) {
      const definition = configKey(key);
      expect(definition, key).toBeDefined();
      expect(definition?.schema.safeParse(definition.default).success, key).toBe(true);
    }
    expect(configKey('calls.rtc_provider')?.default).toBe('none');
    expect(configKey('calls.jitsi')?.default).toEqual({
      domain: null,
      appId: null,
      audience: 'jitsi',
    });
    expect(configKey('calls.relay_only')?.default).toBe(true);
    expect(configKey('calls.turn')).toBeUndefined();
    expect(
      CallLimitsSchema.safeParse({ ...(configKey('calls.limits')?.default as object), perDay: 0 })
        .success,
    ).toBe(false);
  });

  it('refuses a Jitsi app id or audience with characters a token claim should not carry', () => {
    expect(
      CallJitsiSettingsSchema.safeParse({ domain: null, appId: 'jeiger app', audience: 'jitsi' })
        .success,
    ).toBe(false);
    expect(
      CallJitsiSettingsSchema.safeParse({
        domain: 'meet.example.org',
        appId: 'jeiger',
        audience: 'jitsi',
      }).success,
    ).toBe(true);
  });
});

describe('what a client draws', () => {
  const CALLER = '00000000-0000-4000-8000-00000000000a';
  const CALLEE = '00000000-0000-4000-8000-00000000000b';
  const STRANGER = '00000000-0000-4000-8000-00000000000c';

  function call(overrides: Partial<Call> = {}): Call {
    return {
      id: '00000000-0000-4000-8000-000000000001',
      conversationId: '00000000-0000-4000-8000-000000000002',
      callerId: CALLER,
      calleeId: CALLEE,
      media: 'audio',
      status: 'ringing',
      endReason: null,
      startedAt: NOW.toISOString(),
      ringExpiresAt: new Date(NOW.getTime() + 45_000).toISOString(),
      answeredAt: null,
      endsBy: null,
      endedAt: null,
      durationSeconds: null,
      ...overrides,
    };
  }

  it('words every refusal the API can send, and only those', () => {
    for (const reason of CALL_REFUSALS) expect(callRefusalOf(403, reason)).toBe(reason);
    expect(callRefusalOf(404, undefined)).toBe('not_found');
    expect(callRefusalOf(429, undefined)).toBe('throttled');
    // A 5xx is reasonless (q680): the status's word, never a guess.
    expect(callRefusalOf(503, undefined)).toBe('unavailable');
    expect(callRefusalOf(500, undefined)).toBe('other');
    expect(callRefusalOf(403, 'plan')).toBe('other');
  });

  it('knows each side, and nobody else', () => {
    expect(callRoleOf(call(), CALLER)).toBe('caller');
    expect(callRoleOf(call(), CALLEE)).toBe('callee');
    expect(callRoleOf(call(), STRANGER)).toBeNull();
    expect(callCounterpartOf(call(), CALLER)).toBe(CALLEE);
    expect(callCounterpartOf(call(), CALLEE)).toBe(CALLER);
    expect(callCounterpartOf(call({ calleeId: null }), CALLER)).toBeNull();
    expect(callHistoryEntryOf(call(), STRANGER)).toBeNull();
  });

  it('reads every ended reason from both sides', () => {
    const expected: Record<CallEndReason, { caller: CallOutcome; callee: CallOutcome }> = {
      hung_up: { caller: 'failed', callee: 'failed' },
      limit: { caller: 'failed', callee: 'failed' },
      missed: { caller: 'no_answer', callee: 'missed' },
      cancelled: { caller: 'cancelled', callee: 'missed' },
      busy: { caller: 'busy', callee: 'missed' },
      declined: { caller: 'declined', callee: 'declined' },
      reported: { caller: 'reported', callee: 'reported' },
      failed: { caller: 'failed', callee: 'failed' },
    };
    for (const reason of CALL_END_REASONS) {
      const ended = call({ status: 'ended', endReason: reason, endedAt: LATER.toISOString() });
      expect(callHistoryEntryOf(ended, CALLER)).toEqual({
        direction: 'outgoing',
        outcome: expected[reason].caller,
        counterpartId: CALLEE,
      });
      expect(callHistoryEntryOf(ended, CALLEE)?.outcome).toBe(expected[reason].callee);
      expect(callHistoryEntryOf(ended, CALLEE)?.direction).toBe('incoming');

      // Answered first, it is an answered call however it ended.
      const answered = { ...ended, answeredAt: NOW.toISOString(), durationSeconds: 61 };
      expect(callHistoryEntryOf(answered, CALLER)?.outcome).toBe('answered');
      expect(callHistoryEntryOf(answered, CALLEE)?.outcome).toBe('answered');
    }
  });

  it('calls a ringing or answered call live, and puts each side on its screen', () => {
    for (const status of ['ringing', 'active'] as const) {
      expect(callHistoryEntryOf(call({ status }), CALLER)?.outcome).toBe('live');
    }
    expect(callPhaseOf(call(), 'caller')).toBe('outgoing');
    expect(callPhaseOf(call(), 'callee')).toBe('incoming');
    for (const role of ['caller', 'callee'] as const) {
      expect(callPhaseOf(call({ status: 'active' }), role)).toBe('active');
      expect(callPhaseOf(call({ status: 'ended', endReason: 'busy' }), role)).toBe('ended');
    }
  });

  it('formats a duration as a clock', () => {
    expect(formatCallDuration(0)).toBe('0:00');
    expect(formatCallDuration(42)).toBe('0:42');
    expect(formatCallDuration(725)).toBe('12:05');
    expect(formatCallDuration(3_723)).toBe('1:02:03');
    expect(formatCallDuration(-5)).toBe('0:00');
    expect(formatCallDuration(59.9)).toBe('0:59');
  });

  it('reports what a Jitsi client measured, inside the schema, or nothing', () => {
    expect(callQualityOf({ answeredAtMs: 1_000, joinedAtMs: null, everPeerToPeer: false })).toBe(
      null,
    );
    const body = callQualityOf({ answeredAtMs: 1_000, joinedAtMs: 3_499.6, everPeerToPeer: false });
    expect(body).toEqual({ setupMs: 2_500, relayed: true });
    expect(CallQualityBodySchema.safeParse(body).success).toBe(true);
    // A peer-to-peer meeting is not relayed: the deployment let one through.
    expect(callQualityOf({ answeredAtMs: 0, joinedAtMs: 10, everPeerToPeer: true })?.relayed).toBe(
      false,
    );
    // Clamped into the schema's bounds both ways.
    for (const [answered, joined] of [
      [5_000, 1_000],
      [0, 500_000],
    ] as const) {
      const clamped = callQualityOf({
        answeredAtMs: answered,
        joinedAtMs: joined,
        everPeerToPeer: null,
      });
      expect(CallQualityBodySchema.safeParse(clamped).success).toBe(true);
      expect(clamped?.relayed).toBeNull();
    }
    expect(
      callQualityOf({ answeredAtMs: null, joinedAtMs: 1, everPeerToPeer: null })?.setupMs,
    ).toBeNull();
  });
});
