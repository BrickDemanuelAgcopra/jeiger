/**
 * The game routes the Play screen renders from and moves on (`RPS-2`,
 * `RPS-3`, `RPS-6`; P63 · TASK-063).
 *
 * Four routes, read off `modules/game/games.controller.ts`, each parsed with
 * the contracts wire schema and never cast (P51, P56): a field the API renames
 * fails here, on the read, rather than in a 3D scene.
 *
 * ## The phone moves directly; the web goes through a BFF
 *
 * `apps/web` posts a commit to `/api/games/:id/commit` because a browser must
 * never hold the session token. A phone holds it in the keychain and
 * `client.ts` attaches it per call, so a move here is the API route itself —
 * the same route, the same `can()` decision, the same lock (ADR-066 §7).
 *
 * ## What a commit carries, and what it never does
 *
 * `commitPick` sends the **hash** only. The pick and the nonce stay on the
 * device (`lib/game/nonce-store.ts`) until both seals are in; `revealPick` is
 * what carries them, and the server verifies the pair against the hash it
 * kept (PDD §9.2). A refused commit or reveal is an `ApiError` with the
 * server's own sentence, which the panel shows rather than swallows — a commit
 * that failed silently is a forfeited window (`RPS-3`).
 */

import {
  CommitAcceptedSchema,
  GameViewSchema,
  RevealAcceptedSchema,
  RoomTokenSchema,
  RpsHistoryPageSchema,
  RpsLeaderboardSchema,
  RpsPlayerStatsSchema,
  type CommitAccepted,
  type GameView,
  type LeaderboardPeriod,
  type RevealAccepted,
  type RoomToken,
  type RpsHandKind,
  type RpsHistoryPage,
  type RpsLeaderboard,
  type RpsPlayerStats,
} from '@jeiger/contracts';

import { ApiError, api, query } from './client';

const gamePath = (gameId: string): string => `/games/${encodeURIComponent(gameId)}`;

/** A read that answers `null` for "not yours" as well as "not there" — the API does not distinguish. */
async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return null;
    throw error;
  }
}

/** `GET /games/:gameId` — the game from the viewer's side, with the client rules. */
export async function gameView(gameId: string): Promise<GameView | null> {
  return optional(async () => api({ path: gamePath(gameId) }, GameViewSchema));
}

/**
 * `GET /games/:gameId/room-token` — the room JWT (PDD §9.2), five minutes
 * long and scoped to one game and one person.
 *
 * It is not the session token and never reaches the keychain: it is held in
 * component state for the join and asked for again when the room closes.
 * `url` is the API's own `COLYSEUS_URL` and informational only — the socket
 * host is `EXPO_PUBLIC_COLYSEUS_URL` (PRD §12 q339).
 */
export async function roomToken(gameId: string): Promise<RoomToken | null> {
  return optional(async () => api({ path: `${gamePath(gameId)}/room-token` }, RoomTokenSchema));
}

/** `POST /games/:gameId/commit` — the hash, and only the hash. */
export async function commitPick(gameId: string, commit: string): Promise<CommitAccepted> {
  return api(
    { method: 'POST', path: `${gamePath(gameId)}/commit`, body: { commit } },
    CommitAcceptedSchema,
  );
}

/** `POST /games/:gameId/reveal` — the pick and the nonce the hash was made of. */
export async function revealPick(
  gameId: string,
  pick: RpsHandKind,
  nonce: string,
): Promise<RevealAccepted> {
  return api(
    { method: 'POST', path: `${gamePath(gameId)}/reveal`, body: { pick, nonce } },
    RevealAcceptedSchema,
  );
}

/*
 * `RPS-7` (P64): history, the viewer's figures and a board — the three reads
 * `/games` and `/games/leaderboard` render from, each parsed with the wire
 * schema like the four above.
 */

/** `GET /games/history` — finished games, newest first. */
export async function gameHistory(cursor?: string): Promise<RpsHistoryPage> {
  return api({ path: `/games/history${query({ cursor })}` }, RpsHistoryPageSchema);
}

/** `GET /games/me/stats` — wins, losses, forfeits and streaks. */
export async function myGameStats(): Promise<RpsPlayerStats> {
  return api({ path: '/games/me/stats' }, RpsPlayerStatsSchema);
}

/** `GET /games/leaderboard` — a board as last built, with the viewer's own rank. */
export async function leaderboard(
  period: LeaderboardPeriod,
  region: string | null,
): Promise<RpsLeaderboard> {
  return api(
    { path: `/games/leaderboard${query({ period, region: region ?? undefined })}` },
    RpsLeaderboardSchema,
  );
}
