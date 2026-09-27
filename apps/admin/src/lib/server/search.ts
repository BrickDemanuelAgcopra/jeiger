import 'server-only';

/**
 * Discovery's reads over `/admin/search/*` (`SRCH-1`..`SRCH-5`; P95 · TASK-095).
 *
 * Every read asks `permission.search.read`, which the Read-only Auditor and
 * Analytics hold by derivation, and each is parsed with its contracts schema —
 * `AdminSearchSettingsSchema` was added at P95 because P83b's settings view had
 * no caller and no zod twin (P51).
 */

import {
  AdminSearchSettingsSchema,
  SearchAnalyticsSummarySchema,
  SearchFeaturedSlotSchema,
  type AdminSearchSettings,
  type SearchAnalyticsSummary,
  type SearchFeaturedSlot,
} from '@jeiger/contracts';
import { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

export async function searchSettings(): Promise<ReadResult<AdminSearchSettings>> {
  return parsed(await readApi<unknown>('/admin/search/settings'), AdminSearchSettingsSchema);
}

export async function featuredSlots(): Promise<ReadResult<SearchFeaturedSlot[]>> {
  return parsed(
    await readApi<unknown>('/admin/search/featured-slots'),
    z.array(SearchFeaturedSlotSchema),
  );
}

export async function searchAnalytics(window: {
  readonly from: string;
  readonly to: string;
}): Promise<ReadResult<SearchAnalyticsSummary>> {
  return parsed(
    await readApi<unknown>(`/admin/search/analytics${queryString(window)}`),
    SearchAnalyticsSummarySchema,
  );
}
