import 'server-only';

/**
 * §40's Games console reads (`RPS-7`; P64 · TASK-064).
 *
 * One module's API — `modules/game`'s admin routes — read the way
 * `community.ts` reads its three: every answer parsed with the contracts wire
 * schema, so a shape the API changes fails here as "unavailable" rather than
 * drawing a wrong table. Rules is not here: `rps.*` rows come through
 * `config.ts` like every other product rule.
 *
 * `RESULT_SCREENS` is the one preset table §40's "Results & Forfeits" reads
 * from — both the page and `test/unit/games.test.ts` read it, so "what does
 * the *forfeits* filter show" has one answer.
 */

import {
  ADMIN_RPS_RESULT_FILTERS,
  AdminRpsLeaderboardSchema,
  AdminRpsResultSchema,
  AdminRpsRoomsSchema,
  RpsCheatReportSchema,
  type AdminRpsLeaderboard,
  type AdminRpsResult,
  type AdminRpsResultFilter,
  type AdminRpsRooms,
  type LeaderboardPeriod,
  type RpsCheatKind,
  type RpsCheatReport,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const GAMES_PAGE_SIZE = 25;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

const ResultListSchema = z
  .object({ items: z.array(AdminRpsResultSchema), total: z.int().nonnegative() })
  .strict();
export type AdminRpsResultList = z.infer<typeof ResultListSchema>;

const CheatListSchema = z
  .object({ items: z.array(RpsCheatReportSchema), total: z.int().nonnegative() })
  .strict();
export type RpsCheatReportList = z.infer<typeof CheatListSchema>;

export async function listRooms(): Promise<ReadResult<AdminRpsRooms>> {
  return parsed(await readApi<unknown>('/admin/games/rooms'), AdminRpsRoomsSchema);
}

export interface ResultListQuery {
  readonly filter?: AdminRpsResultFilter | undefined;
  readonly userId?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listResults(
  query: ResultListQuery = {},
): Promise<ReadResult<AdminRpsResultList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/games/results${queryString({
        filter: query.filter,
        userId: query.userId,
        limit: query.limit ?? GAMES_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    ResultListSchema,
  );
}

/** §40's "Results & Forfeits", as the API's own filter presets. */
export const RESULT_SCREENS = {
  all: 'All ended games',
  decided: 'Decided by play',
  forfeits: 'Decided by forfeit',
  fallbacks: 'Fallen back to an even split',
  cancelled: 'Cancelled',
} as const satisfies Record<AdminRpsResultFilter, string>;

export function resultFilterOf(value: string | undefined): AdminRpsResultFilter {
  return ADMIN_RPS_RESULT_FILTERS.find((filter) => filter === value) ?? 'all';
}

export async function listLeaderboards(
  period: LeaderboardPeriod,
): Promise<ReadResult<AdminRpsLeaderboard[]>> {
  return parsed(
    await readApi<unknown>(`/admin/games/leaderboards${queryString({ period })}`),
    z.array(AdminRpsLeaderboardSchema),
  );
}

export interface CheatListQuery {
  readonly kind?: RpsCheatKind | undefined;
  readonly userId?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export async function listCheatReports(
  query: CheatListQuery = {},
): Promise<ReadResult<RpsCheatReportList>> {
  return parsed(
    await readApi<unknown>(
      `/admin/games/cheat-reports${queryString({
        kind: query.kind,
        userId: query.userId,
        limit: query.limit ?? GAMES_PAGE_SIZE,
        offset: query.offset ?? 0,
      })}`,
    ),
    CheatListSchema,
  );
}

export type { AdminRpsLeaderboard, AdminRpsResult, AdminRpsRooms, RpsCheatReport };
