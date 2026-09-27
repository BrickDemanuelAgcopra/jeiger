/**
 * The Colyseus client hook (`RPS-2`; PDD §9.2; P63 · TASK-063; ADR-067) —
 * the phone twin of `apps/web/src/components/play/use-rps-room.ts`.
 *
 * What it holds is a **view**: the room's synced state as a parsed snapshot,
 * whether the socket is up, and a way to nudge. What it never holds is a move
 * — a pick, a nonce, a hash — because the room moves nothing; a player commits
 * and reveals on the API and then tells the room to look again (`nudge`).
 *
 * ## The token
 *
 * The room JWT goes on `client.http.authToken`, which the SDK sends as a
 * Bearer header on the matchmake request and as `_authToken` on the socket
 * URL (PRD §12 q338). It is set directly, never through the SDK's own auth
 * helpers (`signIn…`), whose storage on React Native is an in-memory mock —
 * so nothing would persist — but which would still be a second place a
 * credential passes through.
 *
 * ## Reconnection
 *
 * A dropped socket is the SDK's job: `reconnection.enabled` stays on and the
 * seat is held for `allowReconnection`'s 300 s, so a lift, a tunnel or a
 * backgrounded app costs a "reconnecting" badge and nothing else. What the SDK
 * cannot do is come back from a *closed* room — its retries exhausted, the
 * pod gone, the five-minute token expired — so `onLeave` with a code the
 * client did not consent to asks the screen for a fresh token and joins again,
 * backing off. Joining again is safe: the room is rebuilt from the API.
 *
 * ## A cold start (PRD §12 q458)
 *
 * The SDK keeps its reconnection token in memory, so a phone the OS killed
 * mid-match came back as a *new* session — and the room holds a dropped seat
 * for its window and refuses a new session for it, by design, so two tabs
 * cannot both play one seat. The phone therefore mirrors the token to the
 * keychain (`secure-store.ts`, keyed by game) whenever it changes, tries
 * `client.reconnect` with it first on the next open, and falls back to an
 * ordinary join when the room says no. The entry is removed when the room is
 * left or closes. The server's rule is unchanged: whoever holds the token is
 * the dropped session.
 *
 * `?game=<gameId>` is on every request (`RPS_ROOM_ROUTING_PARAM`), which is
 * what the ingress hashes on so both players reach one pod.
 *
 * ## React Native specifics, verified against the installed SDK
 *
 * `@colyseus/sdk`'s WebSocket transport takes `globalThis.WebSocket` first and
 * falls back to `ws` only when there is none; Metro resolves `ws` to its
 * browser shim, which throws only if *called*. Match-making is `fetch`, and
 * `URL` is Expo's. The SDK is imported statically: a phone has no bundle
 * split to protect, and the dynamic import the web uses exists for its CSP.
 */

// Before the SDK: its schema module needs `FinalizationRegistry` at load (q441).
import '@/lib/game/hermes-polyfills';
import { Client } from '@colyseus/sdk';
import { useCallback, useEffect, useRef, useState } from 'react';
import { forgetRoomSeat, loadRoomSeat, saveRoomSeat } from '@/lib/session/secure-store';
import {
  RPS_ROOM_NAME,
  RPS_ROOM_ROUTING_PARAM,
  RpsRoomStateSnapshotSchema,
  type RpsRoomStateSnapshot,
} from '@jeiger/contracts';

/** The slice of `@colyseus/sdk`'s `Room` this hook uses — a fake in tests. */
export interface RoomLike {
  readonly state: unknown;
  readonly reconnectionToken: string;
  readonly reconnection: { enabled: boolean };
  onStateChange(callback: (state: unknown) => void): unknown;
  onMessage(type: '*', callback: (type: string | number, payload: unknown) => void): () => void;
  onLeave(callback: (code: number, reason?: string) => void): unknown;
  onDrop(callback: (code: number, reason?: string) => void): unknown;
  onReconnect(callback: () => void): unknown;
  send(type: string, payload?: unknown): void;
  leave(consented?: boolean): Promise<number>;
}

/** The slice of the SDK's `Client`. */
export interface RoomClientLike {
  readonly http: { authToken?: string };
  joinOrCreate(roomName: string, options: Record<string, unknown>): Promise<RoomLike>;
  reconnect(reconnectionToken: string): Promise<RoomLike>;
}

/** Where the seat's reconnection token outlives the process — the keychain, or a fake in tests. */
export interface SeatStore {
  load(gameId: string): Promise<string | null>;
  save(gameId: string, token: string): Promise<void>;
  forget(gameId: string): Promise<void>;
}

const KEYCHAIN_SEATS: SeatStore = {
  load: loadRoomSeat,
  save: saveRoomSeat,
  forget: forgetRoomSeat,
};

export type RoomStatus = 'connecting' | 'connected' | 'reconnecting' | 'unavailable';

export interface UseRpsRoomOptions {
  readonly gameId: string;
  /** `EXPO_PUBLIC_COLYSEUS_URL` — never `RoomTokenResponse.url` (q339). */
  readonly url: string;
  /** The token the screen fetched for the first join; `null` if it could not. */
  readonly initialToken: string | null;
  /** A fresh token for a later join — `GET /games/:gameId/room-token`. */
  readonly refreshToken: () => Promise<string | null>;
  readonly onMessage?: (type: string, payload: unknown) => void;
  /** Injected in tests; defaults to the real SDK. */
  readonly createClient?: (url: string, gameId: string) => Promise<RoomClientLike>;
  /** Injected in tests to make the backoff instant. */
  readonly retryDelaysMs?: readonly number[];
  /** Injected in tests; defaults to the keychain. */
  readonly seats?: SeatStore;
}

export interface RpsRoomHandle {
  readonly snapshot: RpsRoomStateSnapshot | null;
  readonly status: RoomStatus;
  /** "I have just moved on the API — look again." */
  nudge(type: 'commit' | 'reveal', cycleNo: number): void;
  emote(id: string): void;
}

const DEFAULT_RETRY_MS: readonly number[] = [2_000, 5_000, 15_000, 30_000];

/** Colyseus' `CloseCode.CONSENTED` (4000) — the one code that means "we left". */
const CONSENTED = 4000;

async function realClient(url: string, gameId: string): Promise<RoomClientLike> {
  return new Client(url, {
    urlBuilder: (target) => {
      target.searchParams.set(RPS_ROOM_ROUTING_PARAM, gameId);
      return target.toString();
    },
  }) as unknown as RoomClientLike;
}

export function useRpsRoom(options: UseRpsRoomOptions): RpsRoomHandle {
  const {
    gameId,
    url,
    initialToken,
    refreshToken,
    onMessage,
    createClient = realClient,
    retryDelaysMs = DEFAULT_RETRY_MS,
    seats = KEYCHAIN_SEATS,
  } = options;

  const [snapshot, setSnapshot] = useState<RpsRoomStateSnapshot | null>(null);
  const [status, setStatus] = useState<RoomStatus>('connecting');
  const room = useRef<RoomLike | null>(null);

  // The callbacks are read through refs so that a caller passing a new
  // function on every render does not tear the socket down and join again:
  // the socket follows the game and the endpoint, nothing else.
  const latest = useRef({
    onMessage,
    refreshToken,
    createClient,
    retryDelaysMs,
    initialToken,
    seats,
  });
  useEffect(() => {
    latest.current = { onMessage, refreshToken, createClient, retryDelaysMs, initialToken, seats };
  });

  useEffect(() => {
    let disposed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let firstToken: string | null = latest.current.initialToken;
    let heldChecked = false;

    // The token changes on every (re)join; the SDK assigns it just after it
    // announces one, so read it a microtask later.
    const remember = (joined: RoomLike): void => {
      queueMicrotask(() => {
        if (!disposed && room.current === joined && joined.reconnectionToken.length > 0) {
          void latest.current.seats.save(gameId, joined.reconnectionToken);
        }
      });
    };

    const wire = (joined: RoomLike): void => {
      room.current = joined;
      joined.reconnection.enabled = true;
      remember(joined);
      joined.onStateChange((state) => {
        const parsed = RpsRoomStateSnapshotSchema.safeParse(JSON.parse(JSON.stringify(state)));
        if (parsed.success) setSnapshot(parsed.data);
        else console.error('The room sent a state this build does not recognise.', parsed.error);
      });
      joined.onMessage('*', (type, payload) => {
        latest.current.onMessage?.(String(type), payload);
      });
      joined.onDrop(() => {
        if (!disposed) setStatus('reconnecting');
      });
      joined.onReconnect(() => {
        if (disposed) return;
        setStatus('connected');
        remember(joined);
      });
      joined.onLeave((code) => {
        room.current = null;
        void latest.current.seats.forget(gameId);
        if (disposed || code === CONSENTED) return;
        setStatus('unavailable');
        firstToken = null;
        schedule();
      });
      setStatus('connected');
      attempt = 0;
    };

    const join = async (): Promise<void> => {
      if (disposed) return;
      setStatus((current) => (current === 'connected' ? current : 'connecting'));
      // A cold start inside the reconnection window: reclaim the held seat.
      if (!heldChecked) {
        heldChecked = true;
        let held: string | null = null;
        try {
          held = await latest.current.seats.load(gameId);
        } catch {
          // A keychain that cannot be read is a cold start without a seat.
        }
        if (held !== null && !disposed) {
          try {
            const client = await latest.current.createClient(url, gameId);
            const resumed = await client.reconnect(held);
            if (disposed) {
              void resumed.leave(true);
              return;
            }
            wire(resumed);
            return;
          } catch {
            // Expired, disposed or never ours: forget it and join as usual.
            await latest.current.seats.forget(gameId);
          }
        }
        if (disposed) return;
      }
      try {
        const token = firstToken ?? (await latest.current.refreshToken());
        firstToken = null;
        if (token === null) throw new Error('no room token');
        const client = await latest.current.createClient(url, gameId);
        client.http.authToken = token;
        const joined = await client.joinOrCreate(RPS_ROOM_NAME, { gameId });
        if (disposed) {
          void joined.leave(true);
          return;
        }
        wire(joined);
      } catch {
        if (disposed) return;
        setStatus('unavailable');
        schedule();
      }
    };

    const schedule = (): void => {
      const delays = latest.current.retryDelaysMs;
      const delay = delays[Math.min(attempt, delays.length - 1)] ?? 30_000;
      attempt += 1;
      timer = setTimeout(() => void join(), delay);
    };

    void join();

    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      const current = room.current;
      room.current = null;
      if (current !== null) {
        void current.leave(true);
        void latest.current.seats.forget(gameId);
      }
    };
  }, [gameId, url]);

  const nudge = useCallback((type: 'commit' | 'reveal', cycleNo: number): void => {
    room.current?.send(type, { cycleNo });
  }, []);

  const emote = useCallback((id: string): void => {
    room.current?.send('emote', { emote: id });
  }, []);

  return { snapshot, status, nudge, emote };
}
