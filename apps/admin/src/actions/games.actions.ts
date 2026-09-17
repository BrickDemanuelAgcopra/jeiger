'use server';

/**
 * The Games console's one write (`RPS-7`; P64 · TASK-064): rebuild every
 * leaderboard now, under `permission.games.manage`.
 *
 * An enqueue, not a computation — the worker answers, and the API writes the
 * `admin_audit` row. Everything else the console shows is a rule
 * (`permission.config.edit`, through `config.actions.ts`) or a case
 * (`permission.case.*`, through the Trust & Safety console), which is why
 * there is no second action here.
 */

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const AcceptedSchema = z.object({ jobId: z.string() }).strict();

export interface RebuildResult {
  readonly jobId: string;
}

export async function rebuildLeaderboardsAction(
  _previous: ActionResult<RebuildResult> | undefined,
  form: FormData,
): Promise<ActionResult<RebuildResult>> {
  const guard = await authorise(form, 'permission.games.manage');
  if (!guard.ok) return guard;

  try {
    const body = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/games/leaderboards/rebuild',
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = AcceptedSchema.safeParse(body);
    if (!parsed.success) return failure('The rebuild was accepted but the answer was unreadable.');
    revalidatePath('/games/leaderboards');
    revalidatePath('/system/audit-logs');
    return success({ jobId: parsed.data.jobId });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('The rebuild could not be requested.');
  }
}
