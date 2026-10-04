import 'server-only';

/**
 * System ▸ Experiments' reads (TASK-105d · `FLAG-1`; ADR-160), each parsed
 * with its contracts wire schema so a shape the API changes fails here as
 * "unavailable" rather than drawing a wrong figure (the P51 rule). All four
 * ask `permission.flag.read`; the writes are `experiments.actions.ts`.
 */

import {
  ExperimentAssignmentExplanationSchema,
  ExperimentListSchema,
  ExperimentResultsSchema,
  ExperimentSchema,
  type Experiment,
  type ExperimentAssignmentExplanation,
  type ExperimentAssignmentQuery,
  type ExperimentResults,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { queryString, readApi, type ReadResult } from '@/lib/server/read';

function parsed<T>(result: ReadResult<unknown>, schema: z.ZodType<T>): ReadResult<T> {
  if (!result.ok) return result;
  const outcome = schema.safeParse(result.data);
  return outcome.success ? { ok: true, data: outcome.data } : { ok: false, reason: 'unavailable' };
}

const path = (key: string): string => `/admin/experiments/${encodeURIComponent(key)}`;

/** Every experiment, newest first. */
export async function listExperiments(): Promise<ReadResult<Experiment[]>> {
  const result = parsed(await readApi<unknown>('/admin/experiments'), ExperimentListSchema);
  return result.ok ? { ok: true, data: result.data.items } : result;
}

export async function getExperiment(key: string): Promise<ReadResult<Experiment>> {
  return parsed(await readApi<unknown>(path(key)), ExperimentSchema);
}

export async function experimentResults(key: string): Promise<ReadResult<ExperimentResults>> {
  return parsed(await readApi<unknown>(`${path(key)}/results`), ExperimentResultsSchema);
}

/** The who-is-in lookup: would this person be in, which arm, or which gate kept them out. */
export async function explainAssignment(
  key: string,
  query: ExperimentAssignmentQuery,
): Promise<ReadResult<ExperimentAssignmentExplanation>> {
  return parsed(
    await readApi<unknown>(
      `${path(key)}/assignment${queryString({
        userId: query.userId,
        country: query.country,
        city: query.city,
        platform: query.platform,
      })}`,
    ),
    ExperimentAssignmentExplanationSchema,
  );
}
