'use server';

/**
 * The Trust & Safety console's writes (`TS-1`, `TS-2`, feature map §38, §40).
 *
 * ## Every one of these takes a reason, and the reason is the record
 *
 * `ADMIN_REASON_MIN_LENGTH` is not decoration: the reason lands in
 * `admin_audit` inside the same transaction as the action, and it is what an
 * appeal is decided against. An enforcement with no reason is an accusation
 * nobody can answer, which is why the API refuses it and why this parses it
 * before sending.
 *
 * ## Two verbs, and the difference matters
 *
 * `POST :caseId/actions` takes an action and leaves the case open — a moderator
 * who warns somebody and wants to keep watching, or who removes one photo of
 * five. `POST :caseId/decision` takes an action and closes it, and the *action*
 * decides the closing status: `ignore` dismisses, everything else actions. The
 * caller never names both, so a ban cannot be filed under "dismissed".
 *
 * ## The action's own permission is checked at the API, per action
 *
 * `ENFORCEMENT_PERMISSION` maps each of the thirteen onto a permission that
 * already exists in the catalogue, so no role gains a power it did not have.
 * This console asks for `permission.case.work` — the route's permission — and
 * the API does the per-action check; a screen that tried to replicate the map
 * would be a second copy of a security decision.
 */

import { revalidatePath } from 'next/cache';
import {
  ADMIN_REASON_MAX_LENGTH,
  ADMIN_REASON_MIN_LENGTH,
  EnforcementActionSchema,
  CaseEntityTypeSchema,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const QUEUE_PATH = '/trust-safety/moderation-queue';
const APPEALS_PATH = '/trust-safety/appeals';

const ReasonSchema = z.string().trim().min(ADMIN_REASON_MIN_LENGTH).max(ADMIN_REASON_MAX_LENGTH);

export interface CaseWriteResult {
  readonly id: string;
  readonly status: string;
}

/* ------------------------------------------------------------- assignment */

/** Take a case, hand it back, or give it to somebody else. */
export async function assignCaseAction(
  _previous: ActionResult<CaseWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CaseWriteResult>> {
  const guard = await authorise(form, 'permission.case.work');
  if (!guard.ok) return guard;

  const caseId = String(form.get('caseId') ?? '');
  if (caseId.length === 0) return failure('That case could not be identified.');

  // An empty assignee is `null` — hand it back to the queue, which moves the
  // case to `open`. "Take it" posts the operator's own id.
  const assigneeId = text(form, 'assigneeId') ?? null;

  return post(caseId, 'assignment', { assigneeId }, guard.auth.token, QUEUE_PATH);
}

/* ------------------------------------------------------------------ notes */

export async function addCaseNoteAction(
  _previous: ActionResult<CaseWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CaseWriteResult>> {
  const guard = await authorise(form, 'permission.case.work');
  if (!guard.ok) return guard;

  const caseId = String(form.get('caseId') ?? '');
  if (caseId.length === 0) return failure('That case could not be identified.');

  const parsed = z.object({ body: z.string().trim().min(1).max(4000) }).safeParse({
    body: text(form, 'body'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That note could not be added.');

  return post(caseId, 'notes', parsed.data, guard.auth.token, QUEUE_PATH);
}

/* -------------------------------------------------------------- escalation */

/**
 * Escalate to the next review tier.
 *
 * Bounded by `trust.case_max_tier`: escalating at the top is a 409, because a
 * case that can always be escalated is a case that is never decided.
 */
export async function escalateCaseAction(
  _previous: ActionResult<CaseWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CaseWriteResult>> {
  const guard = await authorise(form, 'permission.case.work');
  if (!guard.ok) return guard;

  const caseId = String(form.get('caseId') ?? '');
  if (caseId.length === 0) return failure('That case could not be identified.');

  const parsed = z.object({ reason: ReasonSchema }).safeParse({ reason: text(form, 'reason') });
  if (!parsed.success) return fromZod(parsed.error, 'That case could not be escalated.');

  return post(caseId, 'escalation', parsed.data, guard.auth.token, QUEUE_PATH);
}

/* ------------------------------------------------------------- enforcement */

const EnforcementSchema = z.object({
  action: EnforcementActionSchema,
  reason: ReasonSchema,
  targetType: CaseEntityTypeSchema.optional(),
  targetId: z.uuid().optional(),
  durationDays: z.int().min(1).max(3650).optional(),
});

/**
 * Take an action, and either close the case or leave it open.
 *
 * `close` is the form's own field rather than two actions, because the body is
 * identical and the two routes differ only in whether the case ends. Splitting
 * them into two exported actions would be two copies of the same parsing.
 */
export async function enforceAction(
  _previous: ActionResult<CaseWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CaseWriteResult>> {
  const guard = await authorise(form, 'permission.case.work');
  if (!guard.ok) return guard;

  const caseId = String(form.get('caseId') ?? '');
  if (caseId.length === 0) return failure('That case could not be identified.');

  const parsed = EnforcementSchema.safeParse({
    action: form.get('action'),
    reason: text(form, 'reason'),
    targetType: text(form, 'targetType'),
    targetId: text(form, 'targetId'),
    durationDays: number(form, 'durationDays'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That action could not be taken.');

  const closing = form.get('close') !== null;
  return post(caseId, closing ? 'decision' : 'actions', parsed.data, guard.auth.token, QUEUE_PATH);
}

/**
 * Reopen a decided case.
 *
 * `reopened` rather than `open`, because "this was decided once already" is
 * what the next moderator most needs to know.
 */
export async function reopenCaseAction(
  _previous: ActionResult<CaseWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CaseWriteResult>> {
  const guard = await authorise(form, 'permission.case.work');
  if (!guard.ok) return guard;

  const caseId = String(form.get('caseId') ?? '');
  if (caseId.length === 0) return failure('That case could not be identified.');

  const parsed = z.object({ reason: ReasonSchema }).safeParse({ reason: text(form, 'reason') });
  if (!parsed.success) return fromZod(parsed.error, 'That case could not be reopened.');

  return post(caseId, 'reopening', parsed.data, guard.auth.token, QUEUE_PATH);
}

/* ---------------------------------------------------------------- appeals */

/** Pick an appeal up for review. */
export async function reviewAppealAction(
  _previous: ActionResult<CaseWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CaseWriteResult>> {
  const guard = await authorise(form, 'permission.case.manage');
  if (!guard.ok) return guard;

  const caseId = String(form.get('caseId') ?? '');
  if (caseId.length === 0) return failure('That case could not be identified.');

  return postTo(
    `/admin/appeals/${encodeURIComponent(caseId)}/review`,
    {},
    guard.auth.token,
    APPEALS_PATH,
  );
}

/**
 * Uphold the original decision, or overturn it.
 *
 * `overturned` lifts every restriction the case imposed and reopens it. What to
 * do instead is a moderator's call rather than a state machine's, which is why
 * an account is never automatically un-banned — the case comes back to the desk.
 */
export async function decideAppealAction(
  _previous: ActionResult<CaseWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<CaseWriteResult>> {
  const guard = await authorise(form, 'permission.case.manage');
  if (!guard.ok) return guard;

  const caseId = String(form.get('caseId') ?? '');
  if (caseId.length === 0) return failure('That case could not be identified.');

  const parsed = z
    .object({ outcome: z.enum(['upheld', 'overturned']), reason: ReasonSchema })
    .safeParse({ outcome: form.get('outcome'), reason: text(form, 'reason') });
  if (!parsed.success) return fromZod(parsed.error, 'That appeal could not be decided.');

  return postTo(
    `/admin/appeals/${encodeURIComponent(caseId)}/decision`,
    parsed.data,
    guard.auth.token,
    APPEALS_PATH,
  );
}

/* ----------------------------------------------------------- restrictions */

/**
 * Lift a live restriction.
 *
 * Takes effect immediately: PDD §6 step 3 and the restrictions port both read
 * the table with no cache in front of them, precisely so a lift cannot outlive
 * itself by a TTL.
 */
export async function liftRestrictionAction(
  _previous: ActionResult<{ readonly lifted: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly lifted: true }>> {
  const guard = await authorise(form, 'permission.case.manage');
  if (!guard.ok) return guard;

  const userId = String(form.get('userId') ?? '');
  const kind = String(form.get('kind') ?? '');
  if (userId.length === 0 || kind.length === 0) {
    return failure('That restriction could not be identified.');
  }

  const parsed = z.object({ reason: ReasonSchema }).safeParse({ reason: text(form, 'reason') });
  if (!parsed.success) return fromZod(parsed.error, 'That restriction could not be lifted.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/restrictions/users/${encodeURIComponent(userId)}/${encodeURIComponent(kind)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(`/users/${userId}`);
    return success({ lifted: true });
  } catch (error) {
    return apiFailure(error, 'That restriction could not be lifted.');
  }
}

/* ----------------------------------------------------------------- shared */

async function post(
  caseId: string,
  segment: string,
  body: unknown,
  token: string,
  path: string,
): Promise<ActionResult<CaseWriteResult>> {
  return postTo(`/admin/cases/${encodeURIComponent(caseId)}/${segment}`, body, token, path);
}

async function postTo(
  apiPath: string,
  body: unknown,
  token: string,
  revalidate: string,
): Promise<ActionResult<CaseWriteResult>> {
  try {
    const result = await apiFetch<CaseWriteResult>({
      method: 'POST',
      path: apiPath,
      body,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(revalidate);
    // The detail page is its own route, so a decision made there has to
    // invalidate it as well as the list it came from.
    revalidatePath(`${QUEUE_PATH}/${result.id}`);
    return success({ id: result.id, status: result.status });
  } catch (error) {
    return apiFailure(error, 'That could not be recorded.');
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function number(form: FormData, name: string): number | undefined {
  const value = text(form, name);
  return value === undefined ? undefined : Number(value);
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
