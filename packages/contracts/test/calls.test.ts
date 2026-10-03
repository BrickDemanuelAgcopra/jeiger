import { describe, expect, it } from 'vitest';

import {
  CALL_ACTS,
  CALL_STATUSES,
  CallJitsiSettingsSchema,
  CallLimitsSchema,
  JitsiDomainSchema,
  JitsiSessionSchema,
  callTransition,
  configKey,
  jitsiRoomName,
  jitsiRoomUrl,
  lapsedAct,
  type CallAct,
  type CallActor,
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
      '#config.p2p.enabled=false&config.startAudioOnly=true&config.prejoinConfig.enabled=false',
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
