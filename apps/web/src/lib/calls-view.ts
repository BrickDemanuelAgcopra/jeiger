/**
 * What one tab knows about a call, and how each thing that happens moves it
 * (`SOC-3`; TASK-104b). Pure, so every transition is a unit test
 * (`test/unit/calls-view.test.ts`) rather than a browser run.
 *
 * ## A tab follows the calls it took part in, and nothing else
 *
 * `call:updated` reaches **every** socket of both people, so a second tab, or
 * a phone, hears about a call this tab never touched. A tab follows a call
 * only once it rang here (`incoming`) or was placed or answered here (it holds
 * the call's Jitsi session) — so the tab that did not answer simply loses its
 * sheet when another device answers, and no tab ever opens a room it holds no
 * token for. Nothing needs the viewer's id: which side this tab is on is how
 * the call reached it.
 *
 * ## A tab's own answer reaches it twice
 *
 * Accepting publishes `call:updated` (active) to every socket of both people
 * — this tab's included — and the stream can deliver it **before** the accept
 * action returns. Read naively that is "another device answered", and the
 * sheet would drop the call this tab is answering (the e2e found exactly
 * that). So pressing Accept marks the ring `answering`, and every update
 * until the action's own answer is held on the ring: `answered` joins (and
 * the provider replays whatever the stream said since, an end included),
 * `answer_failed` lets the sheet go unless the call is still ringing.
 *
 * ## The server decides; the clock only asks
 *
 * The phases follow `callPhaseOf` on the call the API answered. The two
 * instants a tab knows — the ring's end and the cap (`endsBy`) — only make it
 * **ask** (`CallProvider` presses end and reads the call back from the 409),
 * because the stream that would have said so may be the thing that broke.
 */

import {
  CallSchema,
  callPhaseOf,
  callQualityOf,
  type Call,
  type CallQualityBody,
  type CallRefusal,
  type JitsiSession,
} from '@jeiger/contracts';
import { z } from 'zod';

/** A ring as the relay forwards it: the call and the caller's display name. */
export const RelayedIncomingCallSchema = z
  .object({ call: CallSchema, callerName: z.string().nullable() })
  .strict();
export type RelayedIncomingCall = z.infer<typeof RelayedIncomingCallSchema>;

export type CallRole = 'caller' | 'callee';

/** What this tab measured about its own connection to the room. */
export interface RoomFacts {
  readonly answeredAtMs: number | null;
  readonly joinedAtMs: number | null;
  readonly everPeerToPeer: boolean | null;
  /** The other person was in the room and has left it. */
  readonly counterpartLeft: boolean;
}

const NO_FACTS: RoomFacts = {
  answeredAtMs: null,
  joinedAtMs: null,
  everPeerToPeer: null,
  counterpartLeft: false,
};

export type CallState =
  | { readonly phase: 'idle' }
  /** Ringing here; nothing pressed yet. */
  | {
      readonly phase: 'incoming';
      readonly call: Call;
      readonly callerName: string | null;
      /** Accept was pressed here and its answer has not arrived yet. */
      readonly answering: boolean;
    }
  /** Placed or answered here: this tab holds the room's session. */
  | {
      readonly phase: 'outgoing' | 'active';
      readonly call: Call;
      readonly role: CallRole;
      readonly session: JitsiSession;
      readonly counterpartName: string | null;
      readonly facts: RoomFacts;
    }
  /** It ended while this tab held it; the screen says how until dismissed. */
  | {
      readonly phase: 'ended';
      readonly call: Call;
      readonly role: CallRole;
      readonly counterpartName: string | null;
      readonly facts: RoomFacts;
    };

export type CallEvent =
  | { readonly type: 'incoming'; readonly call: Call; readonly callerName: string | null }
  | {
      readonly type: 'placed';
      readonly call: Call;
      readonly session: JitsiSession;
      readonly counterpartName: string | null;
    }
  | {
      readonly type: 'answered';
      readonly call: Call;
      readonly session: JitsiSession;
      readonly atMs: number;
    }
  /** The call as it now stands — from `call:updated`, or an act's answer. */
  | { readonly type: 'moved'; readonly call: Call; readonly atMs: number }
  | { readonly type: 'joined'; readonly atMs: number }
  | { readonly type: 'peer_to_peer'; readonly on: boolean }
  | { readonly type: 'counterpart_left' }
  | { readonly type: 'answering' }
  | { readonly type: 'answer_failed' }
  | { readonly type: 'dismiss' };

export const IDLE: CallState = { phase: 'idle' };

/** The call this tab is following, if any. */
export function followedCall(state: CallState): Call | null {
  return state.phase === 'idle' ? null : state.call;
}

/**
 * Whether this tab is in a call and so must not take another: a ring while
 * one is live here is not drawn (the API already refuses a second live call,
 * and a person can only answer one at a time).
 */
function busy(state: CallState): boolean {
  return state.phase === 'incoming' || state.phase === 'outgoing' || state.phase === 'active';
}

export function callReducer(state: CallState, event: CallEvent): CallState {
  switch (event.type) {
    case 'incoming': {
      if (busy(state) || event.call.status !== 'ringing') return state;
      return {
        phase: 'incoming',
        call: event.call,
        callerName: event.callerName,
        answering: false,
      };
    }
    case 'placed': {
      // `busy` is born ended: the call is over before anybody rang.
      const phase = callPhaseOf(event.call, 'caller');
      const held = {
        call: event.call,
        role: 'caller' as const,
        counterpartName: event.counterpartName,
        facts: NO_FACTS,
      };
      if (phase === 'ended') return { phase: 'ended', ...held };
      return { phase: phase === 'active' ? 'active' : 'outgoing', ...held, session: event.session };
    }
    case 'answered': {
      if (state.phase !== 'incoming' || state.call.id !== event.call.id) return state;
      const held = {
        call: event.call,
        role: 'callee' as const,
        counterpartName: state.callerName,
        facts: { ...NO_FACTS, answeredAtMs: event.atMs },
      };
      return event.call.status === 'ended'
        ? { phase: 'ended', ...held }
        : { phase: 'active', ...held, session: event.session };
    }
    case 'moved': {
      return moved(state, event.call, event.atMs);
    }
    case 'joined': {
      if (state.phase !== 'active' || state.facts.joinedAtMs !== null) return state;
      return { ...state, facts: { ...state.facts, joinedAtMs: event.atMs } };
    }
    case 'peer_to_peer': {
      if (state.phase !== 'active') return state;
      const ever = (state.facts.everPeerToPeer ?? false) || event.on;
      return { ...state, facts: { ...state.facts, everPeerToPeer: ever } };
    }
    case 'counterpart_left': {
      if (state.phase !== 'active') return state;
      return { ...state, facts: { ...state.facts, counterpartLeft: true } };
    }
    case 'answering': {
      return state.phase === 'incoming' ? { ...state, answering: true } : state;
    }
    case 'answer_failed': {
      if (state.phase !== 'incoming') return state;
      return state.call.status === 'ringing' ? { ...state, answering: false } : IDLE;
    }
    case 'dismiss': {
      return state.phase === 'ended' ? IDLE : state;
    }
  }
}

function moved(state: CallState, call: Call, atMs: number): CallState {
  if (state.phase === 'idle' || state.call.id !== call.id) return state;

  if (state.phase === 'incoming') {
    // Accept is in flight here: whatever the stream says (this tab's own
    // answer, or an end right after it), the action's answer decides.
    if (state.answering) return { ...state, call };
    // Answered on another device, or over before anybody here pressed:
    // either way there is nothing left for this tab to show.
    return call.status === 'ringing' ? { ...state, call } : IDLE;
  }
  if (state.phase === 'ended') return { ...state, call };

  const phase = callPhaseOf(call, state.role);
  if (phase === 'ended') {
    return {
      phase: 'ended',
      call,
      role: state.role,
      counterpartName: state.counterpartName,
      facts: state.facts,
    };
  }
  if (phase === 'active') {
    // The caller hears the answer here; the callee already noted pressing it.
    const answeredAtMs = state.facts.answeredAtMs ?? atMs;
    return { ...state, phase: 'active', call, facts: { ...state.facts, answeredAtMs } };
  }
  return { ...state, call };
}

/** The quality summary to post once a call this tab joined has ended, or `null`. */
export function qualityToSend(state: CallState): CallQualityBody | null {
  if (state.phase !== 'ended') return null;
  return callQualityOf(state.facts);
}

/**
 * When this tab should stop waiting and ask: the ring's end, or the cap, plus
 * a grace for the stream to say so first. `null` when nothing is pending.
 */
export function askAtMs(state: CallState, graceMs = 5_000): number | null {
  if (state.phase === 'outgoing' || state.phase === 'incoming') {
    return Date.parse(state.call.ringExpiresAt) + graceMs;
  }
  if (state.phase === 'active' && state.call.endsBy !== null) {
    return Date.parse(state.call.endsBy) + graceMs;
  }
  return null;
}

/** Every refusal a press can come back with, and the one fallback. */
export type CallProblem = CallRefusal | 'other';
