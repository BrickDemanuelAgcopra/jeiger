'use client';

/**
 * The Colyseus client hook (`RPS-2`; PDD §9.2; P62 · TASK-062; ADR-067).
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
 * helpers (`signIn…`), which are what write `colyseus-auth-token` to
 * `localStorage`; a test asserts storage stays empty after a join.
 *
 * ## Reconnection
 *
 * A dropped socket is the SDK's job: `reconnection.enabled` stays on and the
 * seat is held for `allowReconnection`'s 300 s, so `onDrop` → `onReconnect`
 * costs a "reconnecting" badge and nothing else. What the SDK cannot do is
 * come back from a *closed* room — its retries exhausted, the pod gone, the
 * five-minute token expired — so `onLeave` with a code the client did not
 * consent to asks the page for a fresh token and joins again, backing off.
 * Joining again is safe: the room is rebuilt from the API (ADR-067 §2).
 *
 * `?game=<gameId>` is on every request (`RPS_ROOM_ROUTING_PARAM`), which is
 * what the ingress hashes on so both players reach one pod.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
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
}

export type RoomStatus = 'connecting' | 'connected' | 'reconnecting' | 'unavailable';

export interface UseRpsRoomOptions {
  readonly gameId: string;
  /** `NEXT_PUBLIC_COLYSEUS_URL` — never `RoomTokenResponse.url` (q339). */
  readonly url: string;
  /** The token the page minted server-side for the first join; `null` if it could not. */
  readonly initialToken: string | null;
  /** A fresh token for a later join — `GET /api/games/:gameId/room-token`. */
  readonly refreshToken: () => Promise<string | null>;
  readonly onMessage?: (type: string, payload: unknown) => void;
  /** Injected in tests; defaults to the real SDK. */
  readonly createClient?: (url: string, gameId: string) => Promise<RoomClientLike>;
  /** Injected in tests to make the backoff instant. */
  readonly retryDelaysMs?: readonly number[];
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
  const { Client } = await import('@colyseus/sdk');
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
  } = options;

  const [snapshot, setSnapshot] = useState<RpsRoomStateSnapshot | null>(null);
  const [status, setStatus] = useState<RoomStatus>('connecting');
  const room = useRef<RoomLike | null>(null);

  // The callbacks are read through refs so that a caller passing a new
  // function on every render does not tear the socket down and join again:
  // the socket follows the game and the endpoint, nothing else.
  const latest = useRef({ onMessage, refreshToken, createClient, retryDelaysMs, initialToken });
  useEffect(() => {
    latest.current = { onMessage, refreshToken, createClient, retryDelaysMs, initialToken };
  });

  useEffect(() => {
    let disposed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let firstToken: string | null = latest.current.initialToken;

    const wire = (joined: RoomLike): void => {
      room.current = joined;
      joined.reconnection.enabled = true;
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
        if (!disposed) setStatus('connected');
      });
      joined.onLeave((code) => {
        room.current = null;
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
      if (current !== null) void current.leave(true);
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
