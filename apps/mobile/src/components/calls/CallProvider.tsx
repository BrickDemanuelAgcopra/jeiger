/**
 * Calls on the phone (`SOC-3`, feature map §19 "Call"; TASK-104d, the twin of
 * the web's `CallProvider`).
 *
 * Mounted once, in the root layout, for a signed-in person to whom
 * `GET /calls/availability` answers `available` (`CallGate`) — so a ring
 * reaches them on whatever screen they are on, and moving between screens does
 * not drop a call. Where calling is closed nothing here runs: no socket, no
 * sheet, no WebView.
 *
 * ## What it owns
 *
 * - The **socket**: `/ws/chat` for call control alone (`connectCalls`).
 *   `call:incoming` carries no name, so the caller's is read here
 *   (`GET /profiles/:id`) — and because that read is asynchronous, every frame
 *   goes through **one promise chain** and keeps its arrival order: a ring
 *   cancelled at once never reaches the reducer after its own end (the web's
 *   relay does the same, ADR-157 §2).
 * - The **catch-up**: a phone is opened mid-ring far more often than a tab, and
 *   a ring is emitted once. Each time the socket comes up, the newest call in
 *   the person's own history that still rings for them (`ringingFor`) is drawn
 *   as the ring it missed (PRD §12 q1065's open half, closed here).
 * - The **state**: `callReducer` from `@jeiger/contracts` — the web's, moved —
 *   which decides every screen change. This file feeds it and draws what it says.
 * - The **presses**: start (from a thread's `CallButtons`, through context),
 *   accept, decline, hang up / cancel, report (`lib/api/calls.ts`). A refusal
 *   that carries the call (a 409) moves the state to it.
 * - The **asks**: once the ring or the cap is past and the socket has said
 *   nothing, `GET /calls/:id` — a read, never a press: the callee may have
 *   answered a moment before the ring ran out.
 * - The **quality report**: posted once, best effort, when a call this phone
 *   joined ends (`qualityToSend`: setup time and whether it stayed relayed).
 *
 * ## The two overlays
 *
 * The incoming sheet and the call screen are native modals: the rest of the
 * app is unreachable while one is up, and Android's back button does **not**
 * close either while a call is live — leaving a call is a press of Hang up,
 * never a stray gesture. The ring vibrates until it is answered or gone.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Vibration } from 'react-native';
import {
  IDLE,
  askAtMs,
  callReducer,
  qualityToSend,
  ringingFor,
  type Call,
  type CallEvent,
  type CallMedia,
  type CallProblem,
  type CallSession,
  type CallState,
} from '@jeiger/contracts';

import {
  acceptCall,
  callHistory,
  callRefusalFrom,
  callReportReasons,
  callerName,
  declineCall,
  endCall,
  readCall,
  reportCall,
  sendCallQuality,
  startCall,
  type CallReportReason,
} from '@/lib/api/calls';
import { connectCalls } from '@/lib/chat-socket';
import { myUserId } from '@/lib/session/me';

import { CallScreen, IncomingCallSheet } from './CallScreens';

interface CallsContextValue {
  /** Ring the other person of a thread; answers the refusal, or `null` when it rang. */
  readonly place: (
    conversationId: string,
    media: CallMedia,
    counterpartName: string | null,
  ) => Promise<CallProblem | null>;
  /** Whether a call is already on here. */
  readonly inCall: boolean;
}

const CallsContext = createContext<CallsContextValue | null>(null);

/** The provider's verbs, or `null` outside it (calling closed here). */
export function useCalls(): CallsContextValue | null {
  return useContext(CallsContext);
}

/** How long a ring vibrates and rests, repeated until it stops. */
const RING_PATTERN = [0, 1_000, 1_000];

export function CallProvider({ children }: { readonly children: ReactNode }) {
  const [state, dispatch] = useReducer(callReducer, IDLE);
  const [problem, setProblem] = useState<CallProblem | null>(null);
  const [pending, setPending] = useState(false);
  const [reasons, setReasons] = useState<readonly CallReportReason[]>([]);

  /*
   * The newest version of each call the socket has delivered. A start or an
   * accept dispatches after its answer, and the socket may already have said
   * more (the callee answered in under a round trip; the caller hung up while
   * the accept was in flight) — replayed after the dispatch, so no update is
   * lost to the order two channels arrive in.
   */
  const seen = useRef(new Map<string, Call>());
  const replay = useCallback((callId: string) => {
    const latest = seen.current.get(callId);
    if (latest !== undefined) dispatch({ type: 'moved', call: latest, atMs: Date.now() });
  }, []);

  const stateRef = useRef<CallState>(state);
  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  /* --------------------------------------------------------------- socket */
  useEffect(() => {
    let closed = false;
    let close: (() => void) | null = null;
    // One chain: a frame is handed to the reducer only after every earlier one.
    let chain: Promise<void> = Promise.resolve();
    const inOrder = (step: () => Promise<void>): void => {
      chain = chain.then(step).catch(() => undefined);
    };
    const ring = async (call: Call): Promise<void> => {
      const name = call.callerId === null ? null : await callerName(call.callerId);
      if (!closed) dispatch({ type: 'incoming', call, callerName: name });
    };

    const open = async (): Promise<void> => {
      const stop = await connectCalls({
        onIncoming: (call) => {
          inOrder(async () => ring(call));
        },
        onUpdated: (call) => {
          inOrder(async () => {
            seen.current.set(call.id, call);
            if (!closed) dispatch({ type: 'moved', call, atMs: Date.now() });
          });
        },
        onConnected: () => {
          inOrder(async () => {
            const [viewerId, page] = await Promise.all([
              myUserId(),
              callHistory({ limit: 5 }).catch(() => null),
            ]);
            if (viewerId === null || page === null) return;
            const missed = ringingFor(page.items, viewerId, Date.now());
            if (missed !== null && !seen.current.has(missed.id)) await ring(missed);
          });
        },
      });
      if (closed) stop();
      else close = stop;
    };
    void open();

    return () => {
      closed = true;
      close?.();
    };
  }, []);

  /* ----------------------------------------------------------------- ring */
  const ringing = state.phase === 'incoming' && !state.answering;
  useEffect(() => {
    if (!ringing) return undefined;
    Vibration.vibrate(RING_PATTERN, true);
    return () => {
      Vibration.cancel();
    };
  }, [ringing]);

  /* ----------------------------------------------------------------- asks */
  const followedId = state.phase === 'idle' ? null : state.call.id;
  const askAt = askAtMs(state);
  useEffect(() => {
    if (followedId === null || askAt === null) return undefined;
    const timer = setTimeout(
      () => {
        void (async () => {
          const call = await readCall(followedId);
          if (call !== null) dispatch({ type: 'moved', call, atMs: Date.now() });
        })();
      },
      Math.max(0, askAt - Date.now()),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [followedId, askAt]);

  /* -------------------------------------------------------------- quality */
  const reported = useRef(new Set<string>());
  useEffect(() => {
    if (state.phase !== 'ended' || reported.current.has(state.call.id)) return;
    reported.current.add(state.call.id);
    const quality = qualityToSend(state);
    if (quality !== null) void sendCallQuality(state.call.id, quality);
  }, [state]);

  /* ---------------------------------------------------- report reasons */
  // Read once a call is on screen: the catalogue ships empty, and a failed read
  // is the same empty list (the note still files `other`).
  const onScreen = state.phase === 'outgoing' || state.phase === 'active';
  useEffect(() => {
    if (!onScreen) return undefined;
    let live = true;
    void (async () => {
      const list = await callReportReasons();
      if (live) setReasons(list);
    })();
    return () => {
      live = false;
    };
  }, [onScreen]);

  /* --------------------------------------------------------------- presses */

  /** A refusal: word it, and follow the call a 409 carried. */
  const refused = useCallback((caught: unknown): CallProblem => {
    const refusal = callRefusalFrom(caught);
    if (refusal.call !== null) dispatch({ type: 'moved', call: refusal.call, atMs: Date.now() });
    setProblem(refusal.problem);
    return refusal.problem;
  }, []);

  /** Press, then follow the call the answer carries. */
  const run = useCallback(
    async (act: () => Promise<Call>): Promise<boolean> => {
      setPending(true);
      try {
        const call = await act();
        setProblem(null);
        dispatch({ type: 'moved', call, atMs: Date.now() });
        return true;
      } catch (caught) {
        refused(caught);
        return false;
      } finally {
        setPending(false);
      }
    },
    [refused],
  );

  const place = useCallback<CallsContextValue['place']>(
    async (conversationId, media, counterpartName) => {
      const current = stateRef.current;
      if (current.phase !== 'idle' && current.phase !== 'ended') return 'busy';
      setProblem(null);
      let session: CallSession;
      try {
        session = await startCall(conversationId, media);
      } catch (caught) {
        return callRefusalFrom(caught).problem;
      }
      dispatch({ type: 'placed', call: session.call, session: session.jitsi, counterpartName });
      replay(session.call.id);
      return null;
    },
    [replay],
  );

  const accept = useCallback(async () => {
    const current = stateRef.current;
    if (current.phase !== 'incoming') return;
    setPending(true);
    dispatch({ type: 'answering' });
    try {
      const atMs = Date.now();
      const session = await acceptCall(current.call.id);
      setProblem(null);
      dispatch({ type: 'answered', call: session.call, session: session.jitsi, atMs });
      replay(session.call.id);
    } catch (caught) {
      refused(caught);
      dispatch({ type: 'answer_failed' });
    } finally {
      setPending(false);
    }
  }, [refused, replay]);

  const decline = useCallback(async () => {
    const current = stateRef.current;
    if (current.phase !== 'incoming') return;
    await run(async () => declineCall(current.call.id));
  }, [run]);

  const hangUp = useCallback(
    async (reason: 'hung_up' | 'failed') => {
      const current = stateRef.current;
      if (current.phase !== 'outgoing' && current.phase !== 'active') return;
      await run(async () => endCall(current.call.id, reason));
    },
    [run],
  );

  const report = useCallback(
    async (reason: string, note: string): Promise<boolean> => {
      const current = stateRef.current;
      if (current.phase === 'idle') return false;
      return run(async () => reportCall(current.call.id, { reason, note }));
    },
    [run],
  );

  const onRoom = useCallback((event: CallEvent) => {
    dispatch(event);
  }, []);

  const context = useMemo<CallsContextValue>(
    () => ({ place, inCall: state.phase !== 'idle' && state.phase !== 'ended' }),
    [place, state.phase],
  );

  return (
    <CallsContext.Provider value={context}>
      {children}
      {state.phase === 'incoming' ? (
        <IncomingCallSheet
          call={state.call}
          callerName={state.callerName}
          pending={pending}
          problem={problem}
          onAccept={() => void accept()}
          onDecline={() => void decline()}
        />
      ) : null}
      {state.phase === 'outgoing' || state.phase === 'active' || state.phase === 'ended' ? (
        <CallScreen
          state={state}
          pending={pending}
          problem={problem}
          reportReasons={reasons}
          onHangUp={() => void hangUp('hung_up')}
          onReport={report}
          onClose={() => {
            setProblem(null);
            dispatch({ type: 'dismiss' });
          }}
          onRoom={onRoom}
          onRoomLeft={() => void hangUp('hung_up')}
          onRoomFailed={() => void hangUp('failed')}
        />
      ) : null}
    </CallsContext.Provider>
  );
}
