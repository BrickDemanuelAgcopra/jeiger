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
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { questionnaireInputOf } from '@/lib/services-consoles';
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
