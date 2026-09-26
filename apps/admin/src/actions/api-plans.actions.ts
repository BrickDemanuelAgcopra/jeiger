'use server';

/**
 * Monetization ▸ API Plans & Metering and Integrations ▸ APIs/Keys/OAuth — the
 * writes (feature map §39, §36 row 2; `INT-1`, `MON-3`; P91d · TASK-091d;
 * ADR-118).
 *
 * Every verb is `/admin/api/*`'s own and asks `permission.api.manage`; the API
 * writes `admin_audit` in the transaction. The abuse controls are **suspend**
 * and **revoke** — a detection is a Trust & Safety case and is decided there,
 * so this console links to the case rather than acting on it (ADR-119).
 *
 * A tier save keeps its form and calls `refresh()` (P88e). A status move,
 * a suspension and a revocation remove the button that made them, so they
 * `revalidatePath` + `redirect()` with a closed-list outcome (P52, P85e).
 * Creating a tier redirects too, so the create form comes back empty.
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { ApiPlanStatusSchema, detailFieldErrorsOf } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  API_PLANS_PATH,
  applicationPath,
  planStatusOutcome,
  readApiPlanForm,
} from '@/lib/api-plans';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.api.manage' as const;

/* ---------------------------------------------------------------- tiers */

/** `POST /admin/api/plans` — a draft. Nothing is sold until it is put on sale. */
export async function createApiPlanAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const read = readApiPlanForm(form);
  if (!read.ok) {
    return failure('The tier could not be saved as written.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/api/plans',
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The tier could not be created.');
  }
  revalidatePath(API_PLANS_PATH);
  redirect(`${API_PLANS_PATH}?done=plan_created` as Route);
}

/** `PUT /admin/api/plans/:id` — every term, replaced. Applies at once to every application on it. */
export async function saveApiPlanAction(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const planId = z.uuid().safeParse(form.get('planId'));
  if (!planId.success) return failure('That tier could not be identified.');
  const read = readApiPlanForm(form);
  if (!read.ok) {
    return failure('The tier could not be saved as written.', {
      fieldErrors: read.fieldErrors,
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/api/plans/${planId.data}`,
      body: read.input,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The tier could not be saved.');
  }
  refresh();
  return success(null);
}

/** `POST /admin/api/plans/:id/status` — on sale, retired, back on sale. */
export async function setApiPlanStatusAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const planId = z.uuid().safeParse(form.get('planId'));
  const status = ApiPlanStatusSchema.safeParse(form.get('status'));
  if (!planId.success || !status.success) return failure('That change could not be read.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/api/plans/${planId.data}/status`,
      body: { status: status.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The tier’s status could not be changed.');
  }
  revalidatePath(API_PLANS_PATH);
  const outcome = planStatusOutcome(status.data);
  redirect((outcome === undefined ? API_PLANS_PATH : `${API_PLANS_PATH}?done=${outcome}`) as Route);
}

/* --------------------------------------------------------- applications */

/** `POST /admin/api/applications/:id/suspend` — every credential it holds is refused. */
export async function suspendApplicationAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const applicationId = z.uuid().safeParse(form.get('applicationId'));
  if (!applicationId.success) return failure('That application could not be identified.');
  const reason = String(form.get('reason') ?? '').trim();
  if (reason.length < 3 || reason.length > 500) {
    return failure('Say why, in 3 to 500 characters — the business sees it on its portal.', {
      fieldErrors: [{ path: 'reason', code: 'invalid', message: '3 to 500 characters.' }],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/api/applications/${applicationId.data}/suspend`,
      body: { reason },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The application could not be suspended.');
  }
  return landOn(applicationPath(applicationId.data), 'suspended');
}

/** `POST /admin/api/applications/:id/reinstate`. */
export async function reinstateApplicationAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const applicationId = z.uuid().safeParse(form.get('applicationId'));
  if (!applicationId.success) return failure('That application could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/api/applications/${applicationId.data}/reinstate`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The suspension could not be lifted.');
  }
  return landOn(applicationPath(applicationId.data), 'reinstated');
}

/** `POST /admin/api/{keys|oauth-clients}/:id/revoke` — an abuse control, audited. */
export async function revokeCredentialAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const applicationId = z.uuid().safeParse(form.get('applicationId'));
  const credentialId = z.uuid().safeParse(form.get('credentialId'));
  const kind = z.enum(['key', 'client']).safeParse(form.get('kind'));
  if (!applicationId.success || !credentialId.success || !kind.success) {
    return failure('That credential could not be identified.');
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/api/${kind.data === 'key' ? 'keys' : 'oauth-clients'}/${credentialId.data}/revoke`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The credential could not be revoked.');
  }
  return landOn(
    applicationPath(applicationId.data),
    kind.data === 'key' ? 'key_revoked' : 'client_revoked',
  );
}

function landOn(path: string, outcome: string): never {
  revalidatePath(path);
  redirect(`${path}?done=${outcome}` as Route);
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailFieldErrorsOf(error.envelope.details)],
    code: error.code,
  });
}
