'use server';

/**
 * Services Marketplace's one write: a category's questionnaire (`SVC-1`;
 * feature map §21 row "Request a Quote": "dynamic form builder"; P95 ·
 * TASK-095).
 *
 * `PUT /admin/services/questionnaires/:categoryId` under
 * `permission.services.manage` — which only the Super Admin holds (PRD §12
 * q531). The API bumps the version and writes `admin_audit` in the same
 * transaction; a project already written keeps the questions it was written
 * against, because each project froze them (`ServiceProject.questions`).
 *
 * And one decision (TASK-323 · `SVC-2`): a credit asked for an invalid
 * sponsored lead. `POST /admin/services/lead-credit-requests/:leadId/decision`,
 * the same permission. An approval grants the amount to the business as ad
 * credit in the API's own transaction; a rejection needs its note, because the
 * business reads it and the decision is final.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { LEAD_CREDITS_PATH, questionnaireInputOf } from '@/lib/services-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdSchema = z.uuid();

export async function saveQuestionnaireAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.services.manage');
  if (!guard.ok) return guard;

  const categoryId = IdSchema.safeParse(form.get('categoryId'));
  if (!categoryId.success) return failure('That category could not be identified.');

  const input = questionnaireInputOf(form);
  if (!input.ok) {
    return failure('That questionnaire could not be saved.', {
      fieldErrors: input.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/services/questionnaires/${categoryId.data}`,
      body: input.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That questionnaire could not be saved.');
  }

  // Both, because the redirect returns to the page it is already on (P85e).
  const path = `/services-marketplace/projects/questionnaires/${categoryId.data}`;
  revalidatePath(path);
  redirect(`${path}?done=saved`);
}

export async function decideLeadCreditAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.services.manage');
  if (!guard.ok) return guard;

  const leadId = IdSchema.safeParse(form.get('leadId'));
  if (!leadId.success) return failure('That request could not be identified.');
  const decision = form.get('decision');
  if (decision !== 'approve' && decision !== 'reject') {
    return failure('That decision could not be read.');
  }
  const note = String(form.get('note') ?? '').trim();
  if (note.length > 500) {
    return failure('Keep the note to 500 characters.', {
      fieldErrors: [{ path: 'note', code: 'too_long', message: 'At most 500 characters.' }],
      code: 'validation_failed',
    });
  }
  if (decision === 'reject' && note.length === 0) {
    return failure('Say why — the business reads the note, and the decision is final.', {
      fieldErrors: [{ path: 'note', code: 'required', message: 'A note is required to reject.' }],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/services/lead-credit-requests/${leadId.data}/decision`,
      body: { approve: decision === 'approve', ...(note.length === 0 ? {} : { note }) },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.status === 409) {
        return failure('Somebody has already decided this request. Reload the page.');
      }
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That decision could not be recorded. Nothing was granted.');
  }

  revalidatePath(LEAD_CREDITS_PATH);
  redirect(`${LEAD_CREDITS_PATH}?decided=${decision === 'approve' ? 'approved' : 'rejected'}`);
}
