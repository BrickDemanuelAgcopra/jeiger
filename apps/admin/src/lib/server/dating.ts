import 'server-only';

/**
 * §40's Dating console reads (P74 · TASK-074; `DATE-1`, `DATE-3`–`DATE-7`).
 *
 * `modules/dating`'s four explained views and the Share Date list, plus the
 * Travel Mode catalogue `modules/geo` keeps — each parsed with its contracts
 * wire schema, the `games.ts` arrangement, so a shape the API changes fails
 * here as "unavailable" rather than drawing a wrong figure. The rules
 * themselves come through `config.ts`, `flags.ts` and the entitlement matrix;
 * nothing here is a second reader of the `config` table.
 */

import {
  AdminDatingConsumableRulesSchema,
  AdminDatingFeedRulesSchema,
  AdminDatingMatchRulesSchema,
  AdminDateSharePageSchema,
  AdminShareDateRulesSchema,
  TravelCityListSchema,
  type AdminDatingConsumableRules,
  type AdminDatingFeedRules,
  type AdminDatingMatchRules,
  type AdminDateSharePage,
  type AdminShareDateRules,
  type TravelCityList,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export const SHARE_DATE_PAGE_SIZE = 25;

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function feedRules(): Promise<ReadResult<AdminDatingFeedRules>> {
  return parsed(await readApi<unknown>('/admin/dating/feed-rules'), AdminDatingFeedRulesSchema);
}

export async function matchRules(): Promise<ReadResult<AdminDatingMatchRules>> {
  return parsed(await readApi<unknown>('/admin/dating/match-rules'), AdminDatingMatchRulesSchema);
}

export async function consumableRules(): Promise<ReadResult<AdminDatingConsumableRules>> {
  return parsed(
    await readApi<unknown>('/admin/dating/consumable-rules'),
    AdminDatingConsumableRulesSchema,
  );
}

export async function shareDateRules(): Promise<ReadResult<AdminShareDateRules>> {
  return parsed(
    await readApi<unknown>('/admin/dating/share-date-rules'),
    AdminShareDateRulesSchema,
  );
}

/** One page of links, newest first — ids, counts and dates; never a name, contact or link. */
export async function listDateShares(
  cursor: string | undefined,
): Promise<ReadResult<AdminDateSharePage>> {
  return parsed(
    await readApi<unknown>(
      `/admin/dating/share-dates${queryString({ cursor, limit: SHARE_DATE_PAGE_SIZE })}`,
    ),
    AdminDateSharePageSchema,
  );
}

/** The whole Travel Mode catalogue, paused cities included (`permission.location.read`). */
export async function listTravelCities(): Promise<ReadResult<TravelCityList>> {
  return parsed(await readApi<unknown>('/admin/geo/travel-cities'), TravelCityListSchema);
}
