import 'server-only';

/**
 * Dating ▸ Bee/Experiments' reads (TASK-105d · `DATE-7`; ADR-161 §4), parsed
 * with the contracts wire schemas. The overview and the cohort ask
 * `permission.dating.read`, the questionnaire `permission.catalog.read` — a
 * viewer holding one and not the other sees that panel's notice, not a
 * broken page. Counts and display names only: no read here names anybody's
 * answers or proposals.
 */

import {
  AdminBeeCohortSchema,
  AdminBeeOverviewSchema,
  BeeQuestionListSchema,
  BeeQuestionSchema,
  type AdminBeeCohort,
  type AdminBeeOverview,
  type BeeQuestion,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

export async function beeOverview(): Promise<ReadResult<AdminBeeOverview>> {
  return parsed(await readApi<unknown>('/admin/dating/bee'), AdminBeeOverviewSchema);
}

export async function beeCohort(): Promise<ReadResult<AdminBeeCohort>> {
  return parsed(await readApi<unknown>('/admin/dating/bee/cohort'), AdminBeeCohortSchema);
}

/** Every question in every state, in order. */
export async function beeQuestions(): Promise<ReadResult<BeeQuestion[]>> {
  const result = parsed(
    await readApi<unknown>('/admin/dating/bee/questions'),
    BeeQuestionListSchema,
  );
  return result.ok ? { ok: true, data: result.data.items } : result;
}

export async function beeQuestion(key: string): Promise<ReadResult<BeeQuestion>> {
  return parsed(
    await readApi<unknown>(`/admin/dating/bee/questions/${encodeURIComponent(key)}`),
    BeeQuestionSchema,
  );
}
