'use client';

/**
 * Calls in the browser (`SOC-3`, feature map §19 "Call"; TASK-104b).
 *
 * Mounted once, in the consumer layout, for a signed-in person where
 * `GET /calls/availability` says calling is open — so a ring reaches them on
 * whatever page they are on, and an in-app navigation does not drop a call
 * (a layout is not re-mounted by one). Where calling is closed nothing here
 * runs: no stream, no sheet, no script.
 *
 * ## What it owns
 *
 * - The **stream**: `/api/chat/stream?scope=calls` (the relay's call scope),
 *   `call:incoming` with the caller's name and `call:updated`.
 * - The **state**: `callReducer` (`lib/calls-view.ts`), which decides every
 *   screen change; this file only feeds it events and draws what it says.
 * - The **presses**: start (from a thread's `CallButtons`, through context),
 *   accept, decline, hang up / cancel, report — the Server Actions in
 *   `actions/calls.actions.ts`. A refusal that carries the call (a 409) moves
 *   the state to it, so "it already ended" is shown as the ended call.
 * - The **asks**: once the ring or the cap is past and the stream has said
 *   nothing, `GET /api/calls/:id` reads the call (a read, never a press — the
 *   callee may have answered a moment before the ring ran out).
 * - The **quality report**: posted once, best effort, when a call this tab
 *   joined ends (`callQualityOf`: setup time and whether it stayed relayed;
 *   Jitsi reports nothing more, q1059).
 *
 * ## The two overlays
 *
 * The incoming sheet and the call screen are Radix dialogs: focus moves into
 * them, the rest of the page is inert while a call is on screen, and their
 * titles are what a screen reader announces. Escape and a click outside do
 * **not** close the call screen — leaving a call is a press of Hang up, never
 * a stray key — and a tab being closed mid-call asks first (`beforeunload`).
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
} from 'react';
import Link from 'next/link';
import { useFormatter, useLocale, useTranslations } from 'next-intl';
import {
  CALL_SERVER_EVENTS,
  CallSchema,
  callOutcomeOf,
  callRefusalOf,
  formatCallDuration,
  type Call,
  type CallMedia,
  type CallSession,
} from '@jeiger/contracts';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Icon,
} from '@jeiger/ui';

import {
  acceptCall,
  declineCall,
  endCall,
  reportCall,
  sendCallQuality,
  startCall,
} from '@/actions/calls.actions';
import type { ActionResult } from '@/actions/action-result';
import { JitsiRoom } from '@/components/calls/jitsi-room';
import { CSRF_FIELD } from '@/lib/csrf-field';
import {
  IDLE,
  RelayedIncomingCallSchema,
  askAtMs,
  callReducer,
  qualityToSend,
  type CallEvent,
  type CallProblem,
  type CallState,
} from '@/lib/calls-view';

/** A `report_reasons` row for the `call` entity type, as the layout read it. */
export interface CallReportReason {
  readonly key: string;
  readonly label: string;
  readonly requiresNote: boolean;
}

interface CallsContextValue {
  /** Ring the other person of a thread; answers the refusal, or `null` when it rang. */
  readonly place: (
    conversationId: string,
    media: CallMedia,
    counterpartName: string | null,
  ) => Promise<CallProblem | null>;
  /** Whether a call is already on in this tab. */
  readonly inCall: boolean;
}

const CallsContext = createContext<CallsContextValue | null>(null);

/** The provider's verbs, or `null` outside it (calling closed here). */
export function useCalls(): CallsContextValue | null {
  return useContext(CallsContext);
}

export interface CallProviderProps {
  readonly csrf: string;
  readonly reportReasons: readonly CallReportReason[];
  readonly children: React.ReactNode;
}

function formOf(csrf: string, fields: Record<string, string>): FormData {
  const form = new FormData();
  form.set(CSRF_FIELD, csrf);
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  return form;
}

/** A 409's call, carried in `details.call` by the action. */
function callOfRefusal(result: ActionResult<unknown>): Call | null {
  if (result.ok) return null;
  const raw = result.details?.['call'];
  if (raw === undefined) return null;
  try {
    const parsed = CallSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const problemOf = (result: ActionResult<unknown>): CallProblem =>
  result.ok ? 'other' : callRefusalOf(0, result.code);

interface Setters {
  readonly dispatch: (event: CallEvent) => void;
  readonly setProblem: (problem: CallProblem | null) => void;
  readonly setPending: (pending: boolean) => void;
}

/** A press's answer: clear the problem, or word it and move to the call a 409 carried. */
function settle(result: ActionResult<unknown>, { dispatch, setProblem }: Setters): void {
  if (result.ok) {
    setProblem(null);
    return;
  }
  const call = callOfRefusal(result);
  if (call !== null) dispatch({ type: 'moved', call, atMs: Date.now() });
  setProblem(problemOf(result));
}

/** Press, then follow the call the answer carries. */
async function run(
  press: () => Promise<ActionResult<Call | CallSession | null>>,
  setters: Setters,
): Promise<void> {
  setters.setPending(true);
  try {
    const result = await press();
    settle(result, setters);
    if (result.ok && result.data !== null) {
      const call = 'call' in result.data ? result.data.call : result.data;
      setters.dispatch({ type: 'moved', call, atMs: Date.now() });
    }
  } finally {
    setters.setPending(false);
  }
}

/** Read the call as it now stands (`GET /api/calls/:id`); `null` when it cannot be told. */
async function readCall(callId: string): Promise<Call | null> {
  try {
    const response = await fetch(`/api/calls/${encodeURIComponent(callId)}`, {
      cache: 'no-store',
    });
    if (!response.ok) return null;
    const parsed = CallSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function CallProvider({
  csrf,
  reportReasons,
  children,
}: CallProviderProps): React.JSX.Element {
  const [state, dispatch] = useReducer(callReducer, IDLE);
  const [problem, setProblem] = useState<CallProblem | null>(null);
  const [pending, setPending] = useState(false);
  // Whether the upstream socket is up: a ring reaches only a connected tab (q1058).
  const [listening, setListening] = useState(false);

  /*
   * The newest version of each call the stream has delivered. A start or an
   * accept dispatches after its action returns, and the stream may already
   * have said more (the callee answered in under a round trip; the caller
   * hung up while the accept was in flight) — replayed after the dispatch, so
   * no update is lost to the order two channels arrive in.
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

  /* --------------------------------------------------------------- stream */
  useEffect(() => {
    const source = new EventSource('/api/chat/stream?scope=calls');
    const parse = (event: Event): unknown => {
      try {
        return JSON.parse((event as MessageEvent<string>).data) as unknown;
      } catch {
        return undefined;
      }
    };
    // The route says `relay:open` twice: at once with no data (the response
    // started) and again with data once the socket has joined (`openRelay`).
    source.addEventListener('relay:open', (event) => {
      if (parse(event) !== null) setListening(true);
    });
    source.addEventListener('relay:closed', () => {
      setListening(false);
    });
    source.addEventListener('error', () => {
      setListening(false);
    });
    source.addEventListener(CALL_SERVER_EVENTS.incoming, (event) => {
      const ring = RelayedIncomingCallSchema.safeParse(parse(event));
      if (ring.success) {
        dispatch({ type: 'incoming', call: ring.data.call, callerName: ring.data.callerName });
      }
    });
    source.addEventListener(CALL_SERVER_EVENTS.updated, (event) => {
      const call = CallSchema.safeParse(parse(event));
      if (!call.success) return;
      seen.current.set(call.data.id, call.data);
      dispatch({ type: 'moved', call: call.data, atMs: Date.now() });
    });
    return () => {
      source.close();
    };
  }, []);

  /* ----------------------------------------------------------------- asks */
  const followedId = state.phase === 'idle' ? null : state.call.id;
  const askAt = askAtMs(state);
  useEffect(() => {
    if (followedId === null || askAt === null) return;
    const ask = async (): Promise<void> => {
      const call = await readCall(followedId);
      if (call !== null) dispatch({ type: 'moved', call, atMs: Date.now() });
    };
    const timer = setTimeout(
      () => {
        void ask();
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
    if (quality === null) return;
    void sendCallQuality(
      formOf(csrf, { callId: state.call.id, quality: JSON.stringify(quality) }),
    ).catch(() => undefined);
  }, [state, csrf]);

  /* ------------------------------------------------- leaving the tab mid-call */
  const live = state.phase === 'outgoing' || state.phase === 'active';
  useEffect(() => {
    if (!live) return;
    const warn = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
    };
  }, [live]);

  /* --------------------------------------------------------------- presses */

  const place = useCallback<CallsContextValue['place']>(
    async (conversationId, media, counterpartName) => {
      if (stateRef.current.phase !== 'idle' && stateRef.current.phase !== 'ended') return 'busy';
      setProblem(null);
      const result = await startCall(formOf(csrf, { conversationId, media }));
      if (!result.ok) return problemOf(result);
      dispatch({
        type: 'placed',
        call: result.data.call,
        session: result.data.jitsi,
        counterpartName,
      });
      replay(result.data.call.id);
      return null;
    },
    [csrf, replay],
  );

  const accept = useCallback(async () => {
    const current = stateRef.current;
    if (current.phase !== 'incoming') return;
    const form = formOf(csrf, { callId: current.call.id });
    setPending(true);
    dispatch({ type: 'answering' });
    try {
      const atMs = Date.now();
      const result = await acceptCall(form);
      if (result.ok) {
        setProblem(null);
        dispatch({ type: 'answered', call: result.data.call, session: result.data.jitsi, atMs });
        replay(result.data.call.id);
      } else {
        settle(result, { dispatch, setProblem, setPending });
        dispatch({ type: 'answer_failed' });
      }
    } catch (error) {
      dispatch({ type: 'answer_failed' });
      throw error;
    } finally {
      setPending(false);
    }
  }, [csrf, replay]);

  const decline = useCallback(async () => {
    const current = stateRef.current;
    if (current.phase !== 'incoming') return;
    await run(() => declineCall(formOf(csrf, { callId: current.call.id })), {
      dispatch,
      setProblem,
      setPending,
    });
  }, [csrf]);

  const hangUp = useCallback(
    async (reason: 'hung_up' | 'failed' = 'hung_up') => {
      const current = stateRef.current;
      if (current.phase !== 'outgoing' && current.phase !== 'active') return;
      await run(() => endCall(formOf(csrf, { callId: current.call.id, reason })), {
        dispatch,
        setProblem,
        setPending,
      });
    },
    [csrf],
  );

  const report = useCallback(
    async (reason: string, note: string): Promise<boolean> => {
      const current = stateRef.current;
      if (current.phase === 'idle') return false;
      const form = formOf(csrf, { callId: current.call.id, reason, note });
      setPending(true);
      try {
        const result = await reportCall(form);
        settle(result, { dispatch, setProblem, setPending });
        if (result.ok) dispatch({ type: 'moved', call: result.data, atMs: Date.now() });
        return result.ok;
      } finally {
        setPending(false);
      }
    },
    [csrf],
  );

  const context = useMemo<CallsContextValue>(
    () => ({ place, inCall: state.phase !== 'idle' && state.phase !== 'ended' }),
    [place, state.phase],
  );

  return (
    <CallsContext.Provider value={context}>
      {/* State, not content: whether a ring can reach this tab right now. */}
      <span hidden data-testid="calls-stream" data-state={listening ? 'open' : 'connecting'} />
      {children}
      {state.phase === 'incoming' ? (
        <IncomingCallSheet
          call={state.call}
          callerName={state.callerName}
          pending={pending}
          problem={problem}
          onAccept={accept}
          onDecline={decline}
        />
      ) : null}
      {state.phase === 'outgoing' || state.phase === 'active' || state.phase === 'ended' ? (
        <CallScreen
          state={state}
          pending={pending}
          problem={problem}
          reportReasons={reportReasons}
          onHangUp={() => void hangUp('hung_up')}
          onReport={report}
          onClose={() => {
            setProblem(null);
            dispatch({ type: 'dismiss' });
          }}
          onRoom={dispatch}
          onRoomLeft={() => void hangUp('hung_up')}
          onRoomFailed={() => void hangUp('failed')}
        />
      ) : null}
    </CallsContext.Provider>
  );
}

/* ------------------------------------------------------------------ sheet */

function IncomingCallSheet({
  call,
  callerName,
  pending,
  problem,
  onAccept,
  onDecline,
}: {
  readonly call: Call;
  readonly callerName: string | null;
  readonly pending: boolean;
  readonly problem: CallProblem | null;
  readonly onAccept: () => Promise<void>;
  readonly onDecline: () => Promise<void>;
}): React.JSX.Element {
  const t = useTranslations('calls');
  const name = callerName ?? t('someone');
  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
        }}
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
        data-testid="incoming-call"
      >
        <DialogHeader>
          <DialogTitle>
            {call.media === 'video' ? t('incoming.videoTitle') : t('incoming.voiceTitle')}
          </DialogTitle>
          <DialogDescription>{t('incoming.from', { name })}</DialogDescription>
        </DialogHeader>
        {problem === null ? null : (
          <p role="alert" className="text-sm text-danger">
            {t(`refusal.${problem}`)}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button variant="danger" disabled={pending} onClick={() => void onDecline()}>
            <Icon name="phone-off" aria-hidden />
            {t('incoming.decline')}
          </Button>
          <Button disabled={pending} onClick={() => void onAccept()}>
            <Icon name={call.media === 'video' ? 'video' : 'phone'} aria-hidden />
            {t('incoming.accept')}
          </Button>
        </DialogFooter>
        <Link
          href={`/messages/${encodeURIComponent(call.conversationId)}`}
          className="type-caption underline-offset-4 hover:underline"
        >
          {t('incoming.openThread')}
        </Link>
      </DialogContent>
    </Dialog>
  );
}

/* ----------------------------------------------------------------- screen */

type HeldState = Extract<CallState, { phase: 'outgoing' | 'active' | 'ended' }>;

function CallScreen({
  state,
  pending,
  problem,
  reportReasons,
  onHangUp,
  onReport,
  onClose,
  onRoom,
  onRoomLeft,
  onRoomFailed,
}: {
  readonly state: HeldState;
  readonly pending: boolean;
  readonly problem: CallProblem | null;
  readonly reportReasons: readonly CallReportReason[];
  readonly onHangUp: () => void;
  readonly onReport: (reason: string, note: string) => Promise<boolean>;
  readonly onClose: () => void;
  readonly onRoom: (event: CallEvent) => void;
  readonly onRoomLeft: () => void;
  readonly onRoomFailed: () => void;
}): React.JSX.Element {
  const t = useTranslations('calls');
  const format = useFormatter();
  const locale = useLocale();
  const [reporting, setReporting] = useState(false);
  const [reported, setReported] = useState(false);
  const { call } = state;
  const name = state.counterpartName ?? t('someone');
  const title =
    call.media === 'video' ? t('screen.videoWith', { name }) : t('screen.voiceWith', { name });

  const status = ((): string => {
    if (state.phase === 'outgoing') return t('screen.ringing');
    if (state.phase === 'active') {
      if (state.facts.counterpartLeft) return t('screen.counterpartLeft', { name });
      return state.facts.joinedAtMs === null ? t('screen.connecting') : t('screen.connected');
    }
    // Ended: this side's reading of how, the history's rule.
    const outcome = callOutcomeOf(call, state.role);
    if (outcome === 'answered' && call.durationSeconds !== null) {
      return t('ended.answered', { duration: formatCallDuration(call.durationSeconds) });
    }
    return t(`ended.${outcome}`, { name });
  })();

  return (
    <Dialog open>
      <DialogContent
        showCloseButton={false}
        onEscapeKeyDown={(event) => {
          event.preventDefault();
        }}
        onInteractOutside={(event) => {
          event.preventDefault();
        }}
        className="flex h-[min(90dvh,48rem)] w-[min(96vw,64rem)] max-w-none flex-col gap-4"
        data-testid="call-screen"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription aria-live="polite" data-testid="call-status">
            {status}
          </DialogDescription>
          {state.phase === 'active' && call.endsBy !== null ? (
            <p className="type-caption text-foreground-muted">
              {t('screen.endsAt', {
                time: format.dateTime(new Date(call.endsBy), { timeStyle: 'short' }),
              })}
            </p>
          ) : null}
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-hidden rounded-card bg-surface-sunken">
          {state.phase === 'active' ? (
            <JitsiRoom
              session={state.session}
              lang={locale}
              title={t('screen.roomTitle', { name })}
              onJoined={(atMs) => {
                onRoom({ type: 'joined', atMs });
              }}
              onPeerToPeer={(on) => {
                onRoom({ type: 'peer_to_peer', on });
              }}
              onCounterpartLeft={() => {
                onRoom({ type: 'counterpart_left' });
              }}
              onLeft={onRoomLeft}
              onFailed={onRoomFailed}
            />
          ) : (
            <div className="flex size-full items-center justify-center p-6">
              <Icon
                name={call.media === 'video' ? 'video' : 'phone'}
                className="size-12 text-foreground-muted"
                aria-hidden
              />
            </div>
          )}
        </div>

        {problem === null ? null : (
          <p role="alert" className="text-sm text-danger">
            {t(`refusal.${problem}`)}
          </p>
        )}
        {reported ? <output className="text-sm">{t('report.done')}</output> : null}

        {reporting ? (
          <ReportForm
            reasons={reportReasons}
            pending={pending}
            onCancel={() => {
              setReporting(false);
            }}
            onSubmit={async (reason, note) => {
              if (await onReport(reason, note)) {
                setReporting(false);
                setReported(true);
              }
            }}
          />
        ) : null}

        <DialogFooter className="gap-2">
          {reporting || reported ? null : (
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => {
                setReporting(true);
              }}
            >
              {t('screen.report')}
            </Button>
          )}
          {state.phase === 'ended' ? (
            <Button onClick={onClose}>{t('ended.close')}</Button>
          ) : (
            <Button variant="danger" disabled={pending} onClick={onHangUp}>
              <Icon name="phone-off" aria-hidden />
              {state.phase === 'outgoing' ? t('screen.cancel') : t('screen.hangUp')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ----------------------------------------------------------------- report */

/**
 * Report the call. The catalogue for `call` may be empty (it ships empty, like
 * every reason table), in which case the reason is `other` and the note is
 * what a moderator acts on, so it is required (`social.report_note_required_for`).
 */
function ReportForm({
  reasons,
  pending,
  onCancel,
  onSubmit,
}: {
  readonly reasons: readonly CallReportReason[];
  readonly pending: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (reason: string, note: string) => Promise<void>;
}): React.JSX.Element {
  const t = useTranslations('calls.report');
  const [reason, setReason] = useState(reasons[0]?.key ?? 'other');
  const [note, setNote] = useState('');
  const noteRequired =
    reasons.length === 0 || reasons.find((entry) => entry.key === reason)?.requiresNote === true;

  return (
    <form
      className="flex flex-col gap-3 rounded-card border border-border p-4"
      aria-label={t('heading')}
      onSubmit={(event) => {
        event.preventDefault();
        void onSubmit(reason, note);
      }}
    >
      <p className="type-label">{t('heading')}</p>
      <p className="type-caption text-foreground-muted">{t('explain')}</p>
      {reasons.length === 0 ? null : (
        <label className="flex flex-col gap-1 text-sm">
          {t('reason')}
          <select
            name="reason"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
            }}
            className="rounded-input border border-border bg-surface-sunken px-2 py-1"
          >
            {reasons.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="flex flex-col gap-1 text-sm">
        {noteRequired ? t('noteRequired') : t('note')}
        <textarea
          name="note"
          rows={3}
          maxLength={2000}
          required={noteRequired}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
          }}
          className="rounded-input border border-border bg-surface-sunken p-2"
        />
      </label>
      <div className="flex gap-2">
        <Button type="submit" variant="danger" disabled={pending}>
          {t('submit')}
        </Button>
        <Button type="button" variant="secondary" onClick={onCancel}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
