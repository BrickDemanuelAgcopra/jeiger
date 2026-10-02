/**
 * `RpsRoom` — PDD §9.2's Colyseus room, one per game (`RPS-2`, `RPS-6`; P59,
 * ADR-067).
 *
 * **The room is a view, not the truth.** It holds nothing it could not rebuild
 * from `GET /internal/game/rooms/:gameId/state`, it persists nothing, and it
 * decides nothing: a deadline is the forfeit job's, a result is `GameService`'s,
 * and a move is the player's own authenticated call to the API (ADR-066 §7).
 * What the room adds is presence — who is connected, a seat held open for a
 * dropped player, an emote — and *timeliness*: it looks again the moment
 * something could have changed and pushes the difference to both players.
 *
 * ## Joining
 *
 * `joinOrCreate('rps', { gameId })` with the room JWT as the auth token. The
 * static `onAuth` runs before any room is found or created:
 *
 * 1. the token is verified here with the public key — forged and expired tokens
 *    never reach the API;
 * 2. its `gid` must be the `gameId` asked for — a token for one game does not
 *    open another;
 * 3. the API resolves the seat — the only authority on who is in a game.
 *
 * Matchmaking filters on `gameId` alone, and there is no lobby. A seat holds one
 * session: a second tab for a seat that is already connected, or held for a
 * reconnection, is refused rather than allowed to take it over.
 *
 * ## One room per game
 *
 * `filterBy(['gameId'])` finds an *unlocked* room; a full room is locked, so a
 * refused third join would otherwise create a second room for the same game.
 * `onCreate` therefore refuses when any room for the game already exists, on
 * any process — the driver is Redis in every deployed environment.
 */

import { ErrorCode, matchMaker, Room, ServerError, type Client } from '@colyseus/core';
import {
  DEFAULT_EMOTE_IDS,
  RPS_ROOM_NAME,
  RpsRoomEmoteSchema,
  RpsRoomNudgeSchema,
  type RpsRoomView,
  type RpsSeat,
} from '@jeiger/contracts';
import { z } from 'zod';

import { GameApiError, type GameApi } from '../api/game-api.client.js';
import { RoomTokenRejected, type RoomTokenVerifier } from '../auth/room-token-verifier.js';
import { messageOf, type Logger } from '../logger.js';
import type { GameMetrics } from '../telemetry/metrics.js';
import { closesAtWhenOpen, RoomSync, type RoomEvent, type SyncTimers } from './room-sync.js';
import { applyCosmetics, applyView, RpsRoomState, seatStateOf } from './rps-state.js';

export interface RpsRoomDependencies {
  readonly api: GameApi;
  readonly verifier: Pick<RoomTokenVerifier, 'verify'>;
  readonly metrics: GameMetrics;
  readonly logger: Logger;
  /** PDD §9.2: 300. */
  readonly reconnectSeconds: number;
  readonly pollMs: number;
  readonly timers?: SyncTimers;
  readonly now?: () => Date;
}

/** What `onAuth` hands `onJoin` as `client.auth`. */
export interface RpsSeatAuth {
  readonly userId: string;
  readonly gameId: string;
  readonly seat: RpsSeat;
}

const JoinOptionsSchema = z.object({ gameId: z.uuid() });

/**
 * How often a client may send the room anything. A player needs perhaps three
 * messages a cycle; this is headroom for a flaky client, and a hard stop for a
 * script (Colyseus disconnects above it).
 */
const MAX_MESSAGES_PER_SECOND = 10;

/**
 * Emotes: a small bucket per session. A security control like the API's
 * throttle buckets — a constant, not a product rule.
 */
const EMOTE_BURST = 5;
const EMOTE_REFILL_MS = 2_000;

/**
 * State patches every 100 ms. A pick window is thirty minutes long; nothing in
 * this room moves at 20 fps, and a thousand rooms patching at the 50 ms default
 * would spend CPU on silence.
 */
const PATCH_RATE_MS = 100;

/** What a seat may send before the room has read its cosmetics (P102a): the free defaults. */
const DEFAULT_EMOTES: ReadonlySet<string> = new Set(DEFAULT_EMOTE_IDS);

/** The one refusal a joining client sees, whatever the reason. */
const refused = (): ServerError =>
  new ServerError(ErrorCode.AUTH_FAILED, 'Not a seat in this game.');

export function createRpsRoom(deps: RpsRoomDependencies): new () => Room<{ state: RpsRoomState }> {
  const now = deps.now ?? (() => new Date());

  return class RpsRoom extends Room<{ state: RpsRoomState }> {
    override maxClients = 2;
    override patchRate = PATCH_RATE_MS;
    override maxMessagesPerSecond = MAX_MESSAGES_PER_SECOND;

    gameId = '';
    private sync: RoomSync | undefined;
    /** The session holding each seat — connected, or held for a reconnection. */
    private readonly seats = new Map<RpsSeat, string>();
    /** Sessions currently inside `allowReconnection`. */
    private readonly dropped = new Set<string>();
    private readonly emoteBuckets = new Map<string, { tokens: number; at: number }>();
    private startRequested = false;
    private disposed = false;
    /** P102a: each seat's sendable emotes, from the last cosmetics read. */
    private readonly emotes = new Map<RpsSeat, ReadonlySet<string>>();
    private cosmeticsReading = false;
    private cosmeticsAgain = false;

    static override async onAuth(token: string, options: unknown): Promise<RpsSeatAuth> {
      const parsed = JoinOptionsSchema.safeParse(options);
      if (!parsed.success) throw refused();
      const { gameId } = parsed.data;

      let claims: { readonly userId: string; readonly gameId: string };
      try {
        claims = await deps.verifier.verify(token);
      } catch (error) {
        if (!(error instanceof RoomTokenRejected)) {
          deps.logger.error('room token verification failed', { error: messageOf(error) });
        }
        throw refused();
      }
      if (claims.gameId !== gameId) throw refused();

      let resolution;
      try {
        resolution = await deps.api.resolveSeat(gameId, token);
      } catch (error) {
        deps.metrics.apiError('join');
        deps.logger.warn('seat resolution failed', { gameId, error: messageOf(error) });
        throw new ServerError(ErrorCode.MATCHMAKE_UNHANDLED, 'The game is unavailable.');
      }
      if (resolution === undefined || resolution.userId !== claims.userId) throw refused();

      return { userId: resolution.userId, gameId, seat: resolution.seat };
    }

    override async onCreate(options: unknown): Promise<void> {
      const parsed = JoinOptionsSchema.safeParse(options);
      if (!parsed.success) throw new ServerError(ErrorCode.MATCHMAKE_UNHANDLED, 'No game.');
      this.gameId = parsed.data.gameId;

      const existing = await matchMaker.query({
        name: RPS_ROOM_NAME,
        gameId: this.gameId,
      } as never);
      if (existing.length > 0) {
        // The game's room exists and is full; see the header.
        throw new ServerError(ErrorCode.MATCHMAKE_UNHANDLED, 'This game already has a room.');
      }

      this.state = new RpsRoomState();
      this.sync = new RoomSync({
        gameId: this.gameId,
        read: async (gameId) => {
          try {
            return await deps.api.state(gameId);
          } catch (error) {
            deps.metrics.apiError('state');
            throw error;
          }
        },
        onView: (view, events, previous) => this.show(view, events, previous),
        onError: (error, reason) =>
          deps.logger.warn('room could not read its game', {
            gameId: this.gameId,
            reason,
            error: messageOf(error),
          }),
        pollMs: deps.pollMs,
        ...(deps.timers === undefined ? {} : { timers: deps.timers }),
      });

      try {
        await this.sync.refresh('create');
      } catch (error) {
        this.sync.stop();
        throw new ServerError(
          ErrorCode.MATCHMAKE_UNHANDLED,
          error instanceof GameApiError ? 'The game is unavailable.' : 'No such game.',
        );
      }

      this.registerMessages();
      deps.metrics.roomOpened();
      deps.logger.info('room opened', { gameId: this.gameId, roomId: this.roomId });
    }

    override onJoin(client: Client): void {
      const auth = client.auth as RpsSeatAuth;
      if (auth.gameId !== this.gameId) throw refused();

      const holder = this.seats.get(auth.seat);
      if (holder !== undefined && holder !== client.sessionId) {
        // Connected elsewhere, or held for that session's reconnection.
        throw new ServerError(ErrorCode.AUTH_FAILED, 'This seat is already in the game.');
      }
      this.seats.set(auth.seat, client.sessionId);
      seatStateOf(this.state, auth.seat).connected = true;
      deps.logger.info('seat joined', { gameId: this.gameId, seat: auth.seat });

      this.maybeStart();
      void this.sync?.refresh('join');
      this.readCosmetics();
    }

    override onDrop(client: Client): void {
      const auth = client.auth as RpsSeatAuth | undefined;
      if (auth === undefined) return;
      /*
       * P75: Colyseus also drops a client whose `onJoin` threw — a second
       * session refused a seat another session holds. That client holds
       * nothing: marking the seat disconnected would lie about the real holder,
       * and `allowReconnection` on a client that never joined throws
       * `not joined`. Found by the Phase 3 gate's Detox run (a phone relaunched
       * mid-match).
       */
      if (this.seats.get(auth.seat) !== client.sessionId) return;
      seatStateOf(this.state, auth.seat).connected = false;
      this.dropped.add(client.sessionId);
      // The seat stays reserved; `onLeave` follows if nobody comes back.
      void this.allowReconnection(client, deps.reconnectSeconds);
    }

    override onReconnect(client: Client): void {
      const auth = client.auth as RpsSeatAuth;
      this.dropped.delete(client.sessionId);
      seatStateOf(this.state, auth.seat).connected = true;
      deps.metrics.reconnect('resumed');
      void this.sync?.refresh('reconnect');
      this.readCosmetics();
    }

    override onLeave(client: Client): void {
      const auth = client.auth as RpsSeatAuth | undefined;
      this.emoteBuckets.delete(client.sessionId);
      if (this.dropped.delete(client.sessionId)) deps.metrics.reconnect('expired');
      if (auth === undefined) return;
      if (this.seats.get(auth.seat) === client.sessionId) {
        this.seats.delete(auth.seat);
        seatStateOf(this.state, auth.seat).connected = false;
      }
      // Nothing to decide: a player who never returns misses the window, and
      // the forfeit job — not this room — resolves it.
    }

    override onDispose(): void {
      this.sync?.stop();
      if (this.disposed) return;
      this.disposed = true;
      // `onCreate` threw before counting this room if the sync never started.
      if (this.sync?.view !== undefined) deps.metrics.roomClosed();
      deps.logger.info('room closed', { gameId: this.gameId });
    }

    /**
     * Messages are validated here, not by passing the schema to `onMessage`.
     *
     * Colyseus closes the socket of a client whose message fails a registered
     * schema, and a closed socket is `onDrop` — a seat held for five minutes and
     * an opponent watching "disconnected". A client one release behind that sends
     * an emote id this build does not know should lose that emote, not the game.
     * The `maxMessagesPerSecond` cap still drops a client that floods.
     */
    private registerMessages(): void {
      const nudge = (client: Client, message: unknown): void => {
        if (client.auth === undefined || !RpsRoomNudgeSchema.safeParse(message).success) return;
        void this.sync?.refresh('nudge');
      };
      this.onMessage('commit', nudge);
      this.onMessage('reveal', nudge);

      this.onMessage('emote', (client: Client, message: unknown) => {
        const auth = client.auth as RpsSeatAuth | undefined;
        const parsed = RpsRoomEmoteSchema.safeParse(message);
        if (auth === undefined || !parsed.success || !this.takeEmoteToken(client.sessionId)) return;
        // P102a: only an emote this seat owns (or a free default) is relayed.
        if (!(this.emotes.get(auth.seat) ?? DEFAULT_EMOTES).has(parsed.data.emote)) return;
        for (const other of this.clients) {
          if (other.sessionId !== client.sessionId) {
            other.send('emote', { seat: auth.seat, emote: parsed.data.emote });
          }
        }
      });

      // Anything else is ignored rather than answered: a client that sends it is
      // not one of ours.
      this.onMessage('*', () => undefined);
    }

    /**
     * P102a: what each seat has equipped, read when a seat joins or returns —
     * cosmetics change between games, not between cycles, so the per-poll read
     * stays as it was (PRD §12 q1016). Single-flight: a join during a read asks
     * for one more. A failure keeps what the seats showed (the defaults at
     * first): decoration never holds up a match.
     */
    private readCosmetics(): void {
      if (this.cosmeticsReading) {
        this.cosmeticsAgain = true;
        return;
      }
      this.cosmeticsReading = true;
      deps.api
        .cosmetics(this.gameId)
        .then(
          (cosmetics) => {
            if (cosmetics === undefined || this.disposed) return undefined;
            applyCosmetics(this.state, cosmetics);
            this.emotes.set('challenger', new Set(cosmetics.challenger.emotes));
            this.emotes.set('challengee', new Set(cosmetics.challengee.emotes));
            return undefined;
          },
          (error: unknown) => {
            deps.metrics.apiError('cosmetics');
            deps.logger.warn('could not read the seats’ cosmetics', {
              gameId: this.gameId,
              error: messageOf(error),
            });
          },
        )
        .finally(() => {
          this.cosmeticsReading = false;
          if (this.cosmeticsAgain && !this.disposed) {
            this.cosmeticsAgain = false;
            this.readCosmetics();
          }
        });
    }

    /** Open the first window once both players have arrived (idempotent in the API). */
    private maybeStart(): void {
      if (this.startRequested || this.seats.size < 2) return;
      if (this.sync?.view?.state !== 'Created') return;
      this.startRequested = true;
      deps.api.start(this.gameId).then(
        () => void this.sync?.refresh('join'),
        (error: unknown) => {
          this.startRequested = false;
          deps.metrics.apiError('start');
          deps.logger.warn('could not start the game', {
            gameId: this.gameId,
            error: messageOf(error),
          });
        },
      );
    }

    private show(
      view: RpsRoomView,
      events: readonly RoomEvent[],
      previous: RpsRoomView | undefined,
    ): void {
      if (this.disposed) return;
      const observedAt = now();
      applyView(this.state, view, observedAt);

      for (const event of events) {
        switch (event.type) {
          case 'cycle_resolved': {
            const { cycle } = event;
            if (cycle.kind === 'forfeit' || cycle.kind === 'match_forfeit') {
              deps.metrics.forfeit(cycle.kind);
              const closesAt = closesAtWhenOpen(previous, cycle.cycleNo);
              if (closesAt !== undefined) {
                deps.metrics.resolutionLatency(
                  'deadline',
                  Date.parse(cycle.resolvedAt) - Date.parse(closesAt),
                );
              }
            }
            deps.metrics.resolutionLatency(
              'observe',
              observedAt.getTime() - Date.parse(cycle.resolvedAt),
            );
            this.broadcast('cycle_resolved', cycle);
            break;
          }
          case 'match_decided':
            this.broadcast('match_decided', {
              winner: event.winner,
              forfeitedBy: event.forfeitedBy,
            });
            break;
          case 'cancelled':
            this.broadcast('cancelled', {});
            break;
          case 'fallback':
            this.broadcast('fallback', { reason: event.reason });
            break;
        }
      }

      this.maybeStart();
    }

    private takeEmoteToken(sessionId: string): boolean {
      const at = now().getTime();
      const bucket = this.emoteBuckets.get(sessionId) ?? { tokens: EMOTE_BURST, at };
      const refilled = Math.min(
        EMOTE_BURST,
        bucket.tokens + Math.floor((at - bucket.at) / EMOTE_REFILL_MS),
      );
      const next = {
        tokens: refilled,
        at: refilled === bucket.tokens ? bucket.at : at,
      };
      if (next.tokens <= 0) {
        this.emoteBuckets.set(sessionId, next);
        return false;
      }
      this.emoteBuckets.set(sessionId, { ...next, tokens: next.tokens - 1 });
      return true;
    }
  };
}
