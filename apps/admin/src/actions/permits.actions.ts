'use server';

/**
 * Businesses ▸ Products ▸ Permits — the one write: approve or reject a permit
 * under review (TASK-295 · `BIZ-12` D, PDD §8.15 D).
 *
 * `permission.business.verify`, the key `PATCH /admin/permits/:level/:id` asks
 * and the one that already decides a listing's licence and the product queue —
 * mutating, so the Read-only Auditor sees the queue and decides nothing.
 *
 * A rejection needs a reason (`PermitDecisionSchema`), refused here before any
 * request. The decided row leaves the queue, so the form cannot report its own
 * success: the action revalidates and redirects to the same filters with a
 * closed-list `?decided=` the page words (P83d). A 409 — decided or withdrawn
 * meanwhile — lands the same way as `already`.
 */

import { revalidatePath } from 'next/cache';
import type { Route } from 'next';
import { redirect } from 'next/navigation';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  permitDecisionOf,
  permitKindOf,
  permitLevelOf,
  permitsHref,
  PERMITS_PATH,
  permitStatusOf,
  type PermitDecisionOutcome,
} from '@/lib/permit-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export async function decidePermitAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.business.verify');
  if (!guard.ok) return guard;

  const level = permitLevelOf(form.get('level'));
  const permitId = String(form.get('permitId') ?? '');
  if (level === undefined || !UUID.test(permitId)) {
    return failure('That permit could not be identified.');
  }

  const read = permitDecisionOf(form);
  if (!read.ok) {
    return failure(read.message, {
      fieldErrors: [{ path: 'note', code: 'note_required', message: read.message }],
    });
  }

  let outcome: PermitDecisionOutcome = read.decision.status;
  try {
    await apiFetch({
      method: 'PATCH',
      path: `/admin/permits/${level}/${encodeURIComponent(permitId)}`,
      body: read.decision,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
      outcome = 'already';
    } else if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    } else {
      return failure('That decision could not be recorded. Nothing changed.');
    }
  }

  revalidatePath(PERMITS_PATH);
  // The filters ride as hidden fields, narrowed to closed lists, so the
  // redirect can only land on this page.
  redirect(
    permitsHref({
      status: permitStatusOf(stringOf(form.get('filterStatus'))),
      kind: permitKindOf(stringOf(form.get('filterKind'))),
      decided: outcome,
    }) as Route,
  );
}

function stringOf(value: FormDataEntryValue | null): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
