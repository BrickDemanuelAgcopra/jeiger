import 'server-only';

/**
 * §40 ▸ Analytics' reads (P89 · TASK-089c · `ANA-1`, `CS-9`, `MON-5`, `HOME-6`).
 *
 * `GET /admin/analytics/dashboards/:dashboard` and `GET /admin/analytics/top`,
 * both `permission.analytics.view` — the Analytics role and the Read-only
 * Auditor hold it by derivation. Each is **parsed with the contracts wire
 * schema** (P51, P85e: a `.strict()` schema nothing parses with has already
 * drifted); a shape this console does not recognise reads as `unavailable`.
 *
 * `top` answers subject ids and totals and nothing else — the analytics module
 * names nobody and reads no other module's tables. The names are read here from
 * each **owner's public read** (`GET /businesses/:id`, `GET /groups/:id`,
 * `GET /products/:id`), so a console shows exactly what a visitor would, and a
 * subject the owner no longer publishes shows its id and says so.
 */

import {
  AnalyticsDashboardResponseSchema,
  AnalyticsTopResponseSchema,
  type AnalyticsDashboardName,
  type AnalyticsDashboardResponse,
} from '@jeiger/contracts';
import { z } from 'zod';

import type { TopList, TopSubject } from '@/lib/analytics-consoles';
import { queryString, readApi, type ReadResult } from '@/lib/server/read';

export interface AnalyticsRange {
  readonly from: string;
  readonly to: string;
}

export async function adminDashboard(
  dashboard: AnalyticsDashboardName,
  range: AnalyticsRange,
  subjectId?: string,
): Promise<ReadResult<AnalyticsDashboardResponse>> {
  const result = await readApi<unknown>(
    `/admin/analytics/dashboards/${encodeURIComponent(dashboard)}${queryString({ ...range, subjectId })}`,
  );
  if (!result.ok) return result;
  const parsed = AnalyticsDashboardResponseSchema.safeParse(result.data);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, reason: 'unavailable' };
}

export interface TopRow {
  readonly subjectId: string;
  /** `null` when the owner's public read did not answer — shown as the id, with a note. */
  readonly name: string | null;
  readonly currency: string | null;
  readonly total: number;
}

/** A name, and nothing else, from the owner's public projection. */
const NamedSchema = z.object({ name: z.string().min(1) }).loose();

const PUBLIC_READ: Readonly<Record<TopSubject, (id: string) => string>> = {
  business: (id) => `/businesses/${encodeURIComponent(id)}`,
  group: (id) => `/groups/${encodeURIComponent(id)}`,
  product: (id) => `/products/${encodeURIComponent(id)}`,
};

async function nameOf(subjectType: TopSubject, id: string): Promise<string | null> {
  const read = await readApi<unknown>(PUBLIC_READ[subjectType](id));
  if (!read.ok) return null;
  const parsed = NamedSchema.safeParse(read.data);
  return parsed.success ? parsed.data.name : null;
}

export const TOP_LIMIT = 10;

export async function topSubjects(
  list: TopList,
  range: AnalyticsRange,
): Promise<ReadResult<readonly TopRow[]>> {
  const result = await readApi<unknown>(
    `/admin/analytics/top${queryString({
      metric: list.metric,
      subjectType: list.subjectType,
      limit: TOP_LIMIT,
      ...range,
    })}`,
  );
  if (!result.ok) return result;
  const parsed = AnalyticsTopResponseSchema.safeParse(result.data);
  if (!parsed.success) return { ok: false, reason: 'unavailable' };

  const names = await Promise.all(
    parsed.data.items.map(async (item) => nameOf(list.subjectType, item.subjectId)),
  );
  return {
    ok: true,
    data: parsed.data.items.map((item, index) => ({
      subjectId: item.subjectId,
      name: names[index] ?? null,
      currency: item.currency,
      total: item.total,
    })),
  };
}
