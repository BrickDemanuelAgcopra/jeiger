import { describe, expect, it } from 'vitest';

import {
  CALL_ACTS,
  CALL_STATUSES,
  CallLimitsSchema,
  CallSignalPayloadSchema,
  CallTurnSettingsSchema,
  callTransition,
  configKey,
  lapsedAct,
  sanitizeCallSignal,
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

function candidate(line: string) {
  return { type: 'candidate', candidate: line, sdpMid: '0', sdpMLineIndex: 0 } as const;
}

describe('sanitizeCallSignal', () => {
  const HOST = 'candidate:1 1 udp 2122260223 192.168.1.20 54400 typ host generation 0';
  const SRFLX =
    'candidate:2 1 udp 1686052607 203.0.113.7 54400 typ srflx raddr 192.168.1.20 rport 54400';
  const MDNS = 'candidate:3 1 udp 2122260223 4f1c7b2e-1d9a.local 54400 typ host';
  const RELAY =
    'candidate:4 1 udp 41885439 198.51.100.9 3478 typ relay raddr 203.0.113.7 rport 54400';

  it('drops every trickled candidate that names the sender, keeps the relay and the end marker', () => {
    expect(sanitizeCallSignal(candidate(HOST), true)).toBeNull();
    expect(sanitizeCallSignal(candidate(SRFLX), true)).toBeNull();
    expect(sanitizeCallSignal(candidate(MDNS), true)).toBeNull();
    expect(sanitizeCallSignal(candidate(RELAY), true)).toEqual(candidate(RELAY));
    expect(sanitizeCallSignal(candidate(''), true)).toEqual(candidate(''));
  });

  it('strips non-relay candidates and connection addresses from an SDP, keeping CRLF', () => {
    const sdp = [
      'v=0',
      'o=- 4611731400430051336 2 IN IP4 127.0.0.1',
      's=-',
      't=0 0',
      'm=audio 54400 UDP/TLS/RTP/SAVPF 111',
      'c=IN IP4 203.0.113.7',
      'a=rtcp:9 IN IP4 192.168.1.20',
      `a=${HOST}`,
      `a=${SRFLX}`,
      `a=${RELAY}`,
      'a=mid:0',
      '',
    ].join('\r\n');

    const result = sanitizeCallSignal({ type: 'offer', sdp }, true);
    expect(result?.type).toBe('offer');
    const out = result !== null && result.type !== 'candidate' ? result.sdp : '';
    expect(out).not.toContain('192.168.1.20 54400 typ host');
    expect(out).not.toContain('typ srflx');
    expect(out).toContain(`a=${RELAY}`);
    expect(out).toContain('c=IN IP4 0.0.0.0\r\n');
    expect(out).toContain('a=rtcp:9 IN IP4 0.0.0.0\r\n');
    expect(out).not.toContain('203.0.113.7\r\n');
    expect(out).toContain('a=mid:0\r\n');
    expect(out.split('\r\n').length).toBe(sdp.split('\r\n').length - 2);
  });

  it('passes everything through when relay-only is off', () => {
    expect(sanitizeCallSignal(candidate(HOST), false)).toEqual(candidate(HOST));
    const offer = { type: 'offer', sdp: `c=IN IP4 203.0.113.7\r\na=${HOST}\r\n` } as const;
    expect(sanitizeCallSignal(offer, false)).toEqual(offer);
  });
});

describe('the wire and config shapes', () => {
  it('refuses an oversized SDP and an unknown signal type', () => {
    const callId = '6c1f3a0e-8a52-4c54-9a4e-2f7e5f5f1a01';
    expect(
      CallSignalPayloadSchema.safeParse({
        callId,
        signal: { type: 'offer', sdp: 'x'.repeat(16_385) },
      }).success,
    ).toBe(false);
    expect(CallSignalPayloadSchema.safeParse({ callId, signal: { type: 'hangup' } }).success).toBe(
      false,
    );
    expect(
      CallSignalPayloadSchema.safeParse({ callId, signal: { type: 'answer', sdp: 'v=0' } }).success,
    ).toBe(true);
  });

  it('accepts only turn:/stun: addresses for the own TURN server', () => {
    expect(
      CallTurnSettingsSchema.safeParse({ urls: ['turns:turn.example.org:443'], ttlSeconds: 600 })
        .success,
    ).toBe(true);
    expect(
      CallTurnSettingsSchema.safeParse({ urls: ['https://turn.example.org'], ttlSeconds: 600 })
        .success,
    ).toBe(false);
  });

  it('ships every calls.* default valid, with no provider and relay-only on', () => {
    for (const key of [
      'calls.limits',
      'calls.rtc_provider',
      'calls.turn',
      'calls.relay_only',
      'calls.conversation_kinds',
      'calls.require_reply',
    ]) {
      const definition = configKey(key);
      expect(definition, key).toBeDefined();
      expect(definition?.schema.safeParse(definition.default).success, key).toBe(true);
    }
    expect(configKey('calls.rtc_provider')?.default).toBe('none');
    expect(configKey('calls.relay_only')?.default).toBe(true);
    expect(
      CallLimitsSchema.safeParse({ ...(configKey('calls.limits')?.default as object), perDay: 0 })
        .success,
    ).toBe(false);
  });
});
