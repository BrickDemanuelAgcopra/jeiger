/**
 * TASK-104b · what one tab knows about a call (`lib/calls-view.ts`).
 *
 * - A tab follows only a call that rang here or was placed/answered here; a
 *   `call:updated` about any other call changes nothing.
 * - Another device answering takes the sheet away; the ring ending does too.
 * - Every way an answered call ends lands on the ended screen with what the
 *   tab measured, which is what the quality report is built from.
 * - A ring while a call is on here is not drawn.
 * - The asks fall at the ring's end and at the cap, plus the grace.
 */

import { describe, expect, it } from 'vitest';
import {
  CALL_END_REASONS,
  type Call,
  type CallEndReason,
  type JitsiSession,
} from '@jeiger/contracts';

import {
  IDLE,
  RelayedIncomingCallSchema,
  askAtMs,
  callReducer,
  followedCall,
  qualityToSend,
  type CallEvent,
  type CallState,
} from '@/lib/calls-view';

const CALL_ID = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f01';
const OTHER_ID = '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f02';
const AT = '2026-10-03T12:00:00.000Z';
const T0 = Date.parse(AT);

function call(overrides: Partial<Call> = {}): Call {
  return {
    id: CALL_ID,
    conversationId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f03',
    callerId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f04',
    calleeId: '6d0e7a1c-1b2c-4d3e-8f4a-5b6c7d8e9f05',
    media: 'video',
    status: 'ringing',
    endReason: null,
    startedAt: AT,
    ringExpiresAt: new Date(T0 + 45_000).toISOString(),
    answeredAt: null,
    endsBy: null,
    endedAt: null,
    durationSeconds: null,
    ...overrides,
  };
}

const active = (overrides: Partial<Call> = {}): Call =>
  call({
    status: 'active',
    answeredAt: new Date(T0 + 5_000).toISOString(),
    endsBy: new Date(T0 + 3_605_000).toISOString(),
    ...overrides,
  });

const ended = (endReason: CallEndReason, overrides: Partial<Call> = {}): Call =>
  call({ status: 'ended', endReason, endedAt: new Date(T0 + 60_000).toISOString(), ...overrides });

const SESSION: JitsiSession = {
  domain: 'meet.jeiger.test',
  roomName: `jeiger-${CALL_ID}`,
  jwt: 'token',
  url: `https://meet.jeiger.test/jeiger-${CALL_ID}?jwt=token`,
  p2p: false,
  startAudioOnly: false,
};

function play(events: readonly CallEvent[], from: CallState = IDLE): CallState {
  return events.reduce(callReducer, from);
}

describe('a ring', () => {
  it('opens the sheet once, names the caller, and ignores a second ring while one is on', () => {
    const ringing = play([{ type: 'incoming', call: call(), callerName: 'Ana' }]);
    expect(ringing).toEqual({
      phase: 'incoming',
      call: call(),
      callerName: 'Ana',
      answering: false,
    });

    const second = callReducer(ringing, {
      type: 'incoming',
      call: call({ id: OTHER_ID }),
      callerName: 'Bo',
    });
    expect(second).toBe(ringing);
  });

  it('is not drawn for a call that is no longer ringing', () => {
    expect(play([{ type: 'incoming', call: ended('missed'), callerName: null }])).toBe(IDLE);
  });

  it('goes away when another device answers it, or when it ends unanswered', () => {
    const ringing = play([{ type: 'incoming', call: call(), callerName: null }]);
    expect(callReducer(ringing, { type: 'moved', call: active(), atMs: T0 })).toBe(IDLE);
    for (const reason of ['missed', 'cancelled', 'declined'] as const) {
      expect(callReducer(ringing, { type: 'moved', call: ended(reason), atMs: T0 })).toBe(IDLE);
    }
  });

  it('ignores news about a call this tab is not following', () => {
    const ringing = play([{ type: 'incoming', call: call(), callerName: null }]);
    expect(callReducer(ringing, { type: 'moved', call: active({ id: OTHER_ID }), atMs: T0 })).toBe(
      ringing,
    );
    expect(callReducer(IDLE, { type: 'moved', call: active(), atMs: T0 })).toBe(IDLE);
  });

  it('answers into the room with the moment the person pressed', () => {
    const state = play([
      { type: 'incoming', call: call(), callerName: 'Ana' },
      { type: 'answered', call: active(), session: SESSION, atMs: T0 + 5_000 },
    ]);
    expect(state).toMatchObject({
      phase: 'active',
      role: 'callee',
      counterpartName: 'Ana',
      session: SESSION,
      facts: { answeredAtMs: T0 + 5_000, joinedAtMs: null },
    });
  });

  it('waits for its own answer when the stream hears it first', () => {
    // Accept publishes `call:updated` (active) to this tab too, and the stream
    // can deliver it before the action returns.
    const answering = play([
      { type: 'incoming', call: call(), callerName: 'Ana' },
      { type: 'answering' },
      { type: 'moved', call: active(), atMs: T0 + 5_000 },
    ]);
    expect(answering).toMatchObject({ phase: 'incoming', answering: true, call: active() });
    expect(
      callReducer(answering, {
        type: 'answered',
        call: active(),
        session: SESSION,
        atMs: T0 + 5_000,
      }),
    ).toMatchObject({ phase: 'active', role: 'callee', counterpartName: 'Ana' });
    // A refusal (another device answered first) lets the sheet go.
    expect(callReducer(answering, { type: 'answer_failed' })).toBe(IDLE);
    // An end while answering is held for the action's answer too, then heard.
    const endedMeanwhile = play([{ type: 'moved', call: ended('cancelled'), atMs: T0 }], answering);
    expect(endedMeanwhile).toMatchObject({ phase: 'incoming', answering: true });
    expect(callReducer(endedMeanwhile, { type: 'answer_failed' })).toBe(IDLE);
  });

  it('keeps ringing after a failed answer that left the call ringing', () => {
    const state = play([
      { type: 'incoming', call: call(), callerName: null },
      { type: 'answering' },
      { type: 'answer_failed' },
    ]);
    expect(state).toMatchObject({ phase: 'incoming', answering: false });
    expect(callReducer(IDLE, { type: 'answering' })).toBe(IDLE);
    expect(callReducer(IDLE, { type: 'answer_failed' })).toBe(IDLE);
  });

  it('cannot be answered by a tab it never rang in', () => {
    expect(
      callReducer(IDLE, { type: 'answered', call: active(), session: SESSION, atMs: T0 }),
    ).toBe(IDLE);
  });
});

describe('a placed call', () => {
  const placed = play([{ type: 'placed', call: call(), session: SESSION, counterpartName: 'Bo' }]);

  it('rings out, then joins when the answer arrives, timing from the answer', () => {
    expect(placed).toMatchObject({ phase: 'outgoing', role: 'caller', counterpartName: 'Bo' });
    const answered = callReducer(placed, { type: 'moved', call: active(), atMs: T0 + 7_000 });
    expect(answered).toMatchObject({ phase: 'active', facts: { answeredAtMs: T0 + 7_000 } });
  });

  it('is over at once when the callee is busy, and holds no session', () => {
    const busy = play([
      { type: 'placed', call: ended('busy'), session: SESSION, counterpartName: 'Bo' },
    ]);
    expect(busy.phase).toBe('ended');
    expect('session' in busy).toBe(false);
  });

  it('ends on every reason, keeping what was measured', () => {
    for (const reason of CALL_END_REASONS) {
      const state = play(
        [
          { type: 'moved', call: active(), atMs: T0 + 5_000 },
          { type: 'joined', atMs: T0 + 6_500 },
          { type: 'peer_to_peer', on: false },
          { type: 'moved', call: ended(reason), atMs: T0 + 60_000 },
        ],
        placed,
      );
      expect(state.phase).toBe('ended');
      expect(qualityToSend(state)).toEqual({ setupMs: 1_500, relayed: true });
    }
  });
});

describe('the room', () => {
  const inRoom = play([
    { type: 'placed', call: active(), session: SESSION, counterpartName: null },
  ]);

  it('keeps the first join, remembers any peer-to-peer moment, and the other leaving', () => {
    const state = play(
      [
        { type: 'joined', atMs: T0 + 1_000 },
        { type: 'joined', atMs: T0 + 9_000 },
        { type: 'peer_to_peer', on: true },
        { type: 'peer_to_peer', on: false },
        { type: 'counterpart_left' },
      ],
      inRoom,
    );
    expect(state).toMatchObject({
      phase: 'active',
      facts: { joinedAtMs: T0 + 1_000, everPeerToPeer: true, counterpartLeft: true },
    });
  });

  it('sends nothing for a call this tab never joined', () => {
    const state = callReducer(inRoom, { type: 'moved', call: ended('failed'), atMs: T0 });
    expect(state.phase).toBe('ended');
    expect(qualityToSend(state)).toBeNull();
    expect(qualityToSend(inRoom)).toBeNull();
  });

  it('is left for good: an ended screen is dismissed, and only an ended one', () => {
    const over = callReducer(inRoom, { type: 'moved', call: ended('hung_up'), atMs: T0 });
    expect(callReducer(over, { type: 'dismiss' })).toBe(IDLE);
    expect(callReducer(inRoom, { type: 'dismiss' })).toBe(inRoom);
    // An ended call cannot come back to life from a late frame.
    expect(callReducer(over, { type: 'moved', call: active(), atMs: T0 }).phase).toBe('ended');
    expect(followedCall(IDLE)).toBeNull();
    expect(followedCall(over)?.id).toBe(CALL_ID);
  });
});

describe('the asks', () => {
  it('fall at the ring’s end and at the cap, plus the grace', () => {
    const ringing = play([{ type: 'incoming', call: call(), callerName: null }]);
    expect(askAtMs(ringing)).toBe(T0 + 45_000 + 5_000);
    const placed = play([
      { type: 'placed', call: call(), session: SESSION, counterpartName: null },
    ]);
    expect(askAtMs(placed, 0)).toBe(T0 + 45_000);
    const live = callReducer(placed, { type: 'moved', call: active(), atMs: T0 });
    expect(askAtMs(live, 0)).toBe(T0 + 3_605_000);
    expect(askAtMs(IDLE)).toBeNull();
    expect(askAtMs(callReducer(live, { type: 'moved', call: ended('limit'), atMs: T0 }))).toBe(
      null,
    );
  });
});

describe('the relayed ring', () => {
  it('parses the call with the caller’s name, and refuses anything else', () => {
    expect(RelayedIncomingCallSchema.safeParse({ call: call(), callerName: null }).success).toBe(
      true,
    );
    expect(RelayedIncomingCallSchema.safeParse(call()).success).toBe(false);
    expect(
      RelayedIncomingCallSchema.safeParse({ call: call(), callerName: 'A', extra: 1 }).success,
    ).toBe(false);
  });
});
