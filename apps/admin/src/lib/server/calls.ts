import 'server-only';

/**
 * Social ▸ Calls — the reads (`SOC-3`, feature map §19 Super Admin column
 * "RTC provider, eligibility, geo flags, analytics"; TASK-104c over TASK-104a's
 * `/admin/calls/*`).
 *
 * | Read | API route | Asks |
 * |---|---|---|
 * | {@link callRules} | `GET /admin/calls/rules` | `permission.config.read` |
 * | {@link callStats} | `GET /admin/calls/stats?days=` | `permission.config.read` |
 * | {@link adminCall} | `GET /admin/calls/:callId` | `permission.case.read` |
 *
 * None of them lists calls. The stats are counts, rates and percentiles with
 * nobody on any row, and the one read that names the two parties answers a
 * single call by its id — the id a `call` case carries — under the permission
 * a case is read with. A list of who called whom would be the surveillance
 * tool `social-consoles.ts`' header refuses.
 *
 * Every answer is parsed with the contracts schema the API answers with, so a
 * shape this build does not know is "unavailable", never a half-drawn table.
 */

import {
  AdminCallSchema,
  CallRulesSchema,
  CallStatsSchema,
  IdSchema,
  type AdminCall,
  type CallRules,
  type CallStats,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const value = schema.safeParse(result.data);
  return value.success ? { ok: true, data: value.data } : { ok: false, reason: 'unavailable' };
}

export async function callRules(): Promise<ReadResult<CallRules>> {
  return parsed(await readApi<unknown>('/admin/calls/rules'), CallRulesSchema);
}

export async function callStats(days: number): Promise<ReadResult<CallStats>> {
  return parsed(
    await readApi<unknown>(`/admin/calls/stats${queryString({ days })}`),
    CallStatsSchema,
  );
}

/** One call for a `call` case; an id that is not one is `not_found` without asking. */
export async function adminCall(callId: string): Promise<ReadResult<AdminCall>> {
  if (!IdSchema.safeParse(callId).success) return { ok: false, reason: 'not_found' };
  return parsed(
    await readApi<unknown>(`/admin/calls/${encodeURIComponent(callId)}`),
    AdminCallSchema,
  );
}
