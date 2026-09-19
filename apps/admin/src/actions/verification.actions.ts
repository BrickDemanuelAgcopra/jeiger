'use server';

/**
 * Trust & Safety ▸ Verification's two writes (P74 · `VER-1`), both
 * `permission.verification.review` and both carrying a reason the API writes
 * to `admin_audit` inside the decision's own transaction:
 *
 * - **decide** an attempt waiting for a person — approve, or reject with one of
 *   `VERIFICATION_REJECTION_CODES` (the person is shown that code's sentence,
 *   never the reviewer's words);
 * - **re-verify** an account — risk-triggered: the badge comes off and the
 *   person is asked again at no cost to their retries.
 *
 * Each parses with the schema the API parses with
 * (`PersonVerificationDecisionSchema`, `ReverificationRequestSchema`), so a
 * rejection with no code is refused here with the same field error.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  AdminPersonVerificationSchema,
  PersonVerificationDecisionSchema,
  ReverificationRequestSchema,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const QUEUE_PATH = '/trust-safety/verification';
const IdSchema = z.uuid();

export interface DecisionResult {
  readonly status: string;
}

export async function decideAttemptAction(
  _previous: ActionResult<DecisionResult> | undefined,
  form: FormData,
): Promise<ActionResult<DecisionResult>> {
  const guard = await authorise(form, 'permission.verification.review');
  if (!guard.ok) return guard;

  const attemptId = IdSchema.safeParse(form.get('attemptId'));
  if (!attemptId.success) return failure('That attempt could not be identified.');

  const decision = text(form, 'decision');
  const parsed = PersonVerificationDecisionSchema.safeParse(
    decision === 'reject'
      ? { decision, rejectionCode: text(form, 'rejectionCode'), reason: text(form, 'reason') }
      : { decision, reason: text(form, 'reason') },
  );
  if (!parsed.success) return fromZod(parsed.error, 'That decision could not be recorded.');

  let decided: string;
  try {
    const body = await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/verification/attempts/${attemptId.data}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const answer = AdminPersonVerificationSchema.safeParse(body);
    if (!answer.success) return failure('The decision was recorded but the answer was unreadable.');
    decided = answer.data.status;
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }

  revalidatePath(QUEUE_PATH);
  /*
   * A decided attempt is no longer `review`, so the page that re-renders draws
   * no form — and a message this form returned would be unmounted with it (the
   * P52 rule). The page says what happened instead, from a status it checks
   * against the closed list. `redirect` throws, so it stays outside the `try`.
   */
  redirect(`${QUEUE_PATH}/${attemptId.data}?decided=${decided}`);
}

export async function reverifyAction(
  _previous: ActionResult<{ readonly done: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly done: true }>> {
  const guard = await authorise(form, 'permission.verification.review');
  if (!guard.ok) return guard;

  const userId = IdSchema.safeParse(form.get('userId'));
  if (!userId.success) return failure('That account could not be identified.');

  const parsed = ReverificationRequestSchema.safeParse({
    kind: text(form, 'kind'),
    reason: text(form, 'reason'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That request could not be recorded.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/verification/users/${userId.data}/reverify`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(QUEUE_PATH, 'layout');
    return success({ done: true });
  } catch (error) {
    return apiFailure(error, 'That request could not be recorded.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
