import 'server-only';

/**
 * The game reads the Play page renders from (`RPS-2`; P62 · TASK-062).
 *
 * Both are parsed with the contracts wire schema, never cast (P51): a field
 * the API renames fails here, on the server, rather than in a scene.
 *
 * `roomToken` hands back a credential meant for the browser — the room JWT
 * (PDD §9.2), five minutes long and scoped to one game and one person. It is
 * not the session token and is never written to a cookie; the page passes it
 * to the client arena as a prop for the first join, and a later re-join asks
 * `GET /api/games/:gameId/room-token` for a fresh one.
 */

import type { z } from 'zod';
import {
  GameViewSchema,
  RoomTokenSchema,
  RpsHistoryPageSchema,
  RpsLeaderboardSchema,
  RpsPlayerStatsSchema,
  type GameView,
  type LeaderboardPeriod,
  type RoomToken,
  type RpsHistoryPage,
  type RpsLeaderboard,
  type RpsPlayerStats,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

function parse<T>(path: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${path} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

async function readSignedIn<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return parse(path, schema, payload);
  } catch (error) {
    // 404 is also "not one of the two players" — the API does not distinguish.
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

const gamePath = (gameId: string): string => `/games/${encodeURIComponent(gameId)}`;

/** `GET /games/:gameId` — the game from the viewer's side, or `null`. */
export async function gameView(gameId: string): Promise<GameView | null> {
  return readSignedIn(gamePath(gameId), GameViewSchema);
}

/** `GET /games/:gameId/room-token` — the room JWT for the first join, or `null`. */
export async function roomToken(gameId: string): Promise<RoomToken | null> {
  return readSignedIn(`${gamePath(gameId)}/room-token`, RoomTokenSchema);
}

/*
 * `RPS-7` (P64): the three reads `/games` and `/games/leaderboard` render from.
 * Each is parsed with the contracts wire schema like the two above; a signed-out
 * visitor gets `null` and the page redirects to sign in.
 */

/** `GET /games/history` — finished games, newest first, or `null` signed out. */
export async function gameHistory(cursor?: string): Promise<RpsHistoryPage | null> {
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
  return readSignedIn(`/games/history${query}`, RpsHistoryPageSchema);
}

/** `GET /games/me/stats` — wins, losses, forfeits and streaks, or `null` signed out. */
export async function myGameStats(): Promise<RpsPlayerStats | null> {
  return readSignedIn('/games/me/stats', RpsPlayerStatsSchema);
}

/** `GET /games/leaderboard` — a board as last built, with the viewer's own rank. */
export async function leaderboard(
  period: LeaderboardPeriod,
  region: string | null,
): Promise<RpsLeaderboard | null> {
  const params = new URLSearchParams({ period });
  if (region !== null) params.set('region', region);
  return readSignedIn(`/games/leaderboard?${params.toString()}`, RpsLeaderboardSchema);
}
