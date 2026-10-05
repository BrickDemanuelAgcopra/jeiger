'use server';

/**
 * Monetization ▸ Certified Partner Program's writes (TASK-106f · `MON-3`;
 * ADR-162). The API audits each in the transaction that makes it.
 *
 * Keys, as the routes ask them (PRD §12 q1100): programs, audits and
 * decisions are the services marketplace's `permission.services.manage`;
 * answering a dispute moves what a business owes, so it is
 * `permission.finance.manage`.
 *
 * The boxes are parsed with the **contracts' own write schemas** before a
 * request is made, so most refusals land on their box; the API still judges
 * the state under its row lock (frozen criteria, `audit_required`,
 * `invalid_transition`), and its 409 is shown as it words it.
 *
 * A create, a transition, an audit, a decision and an answer each change which
 * controls the page should draw, so they `redirect()` with a closed-list
 * outcome (`?done=`); a program edit stays on the page (`revalidatePath` +
 * `refresh()`, the P85e rule) and keeps its boxes through a refusal (P88e).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  CertificationAuditInputSchema,
  CertificationDecisionInputSchema,
  CertifiedCriterionSchema,
  CertifiedProgramInputSchema,
  CertifiedProgramSchema,
  CertifiedProgramTransitionSchema,
  CertifiedProgramUpdateSchema,
  IdSchema,
  ReferralDisputeResolutionSchema,
  type FieldError,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  APPLICATIONS_PATH,
  CPP_PATH,
  OUTCOME_OF_DECISION,
  OUTCOME_OF_PROGRAM_ACTION,
  REFERRAL_JOBS_PATH,
  STATEMENTS_PATH,
  applicationPath,
  criteriaFromText,
  estimatesFromText,
  programErrorTarget,
  programPath,
  referralJobPath,
  type CppOutcome,
  type LineProblem,
} from '@/lib/certified-partner-consoles';
import { minorUnitsOf } from '@/lib/enterprise-ads-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const MANAGE = 'permission.services.manage';
const FINANCE = 'permission.finance.manage';

export interface ProgramSaved {
  readonly id: string;
}

/** Create a draft for one category, then open its page. */
export async function createProgramAction(
  _previous: ActionResult<ProgramSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ProgramSaved>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const boxes = programBoxes(form);
  if (!boxes.ok) return boxes;
  const parsed = CertifiedProgramInputSchema.safeParse({
    categoryId: text(form, 'categoryId') ?? '',
    ...boxes.data,
  });
  if (!parsed.success) return refused(parsed.error, 'That program could not be created.');

  let created: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/certified-programs',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const program = CertifiedProgramSchema.safeParse(answer);
    if (!program.success) {
      revalidatePath(CPP_PATH);
      return failure('The program was created, but its answer could not be read. Reload the list.');
    }
    created = program.data.id;
  } catch (error) {
    return apiFailure(error, 'That program could not be created.');
  }
  revalidatePath(CPP_PATH);
  redirect(href(programPath(created), 'created'));
}

/** Replace the editable fields; the page stays where it is. */
export async function updateProgramAction(
  _previous: ActionResult<ProgramSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ProgramSaved>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('programId'));
  if (!id.success) return failure('That program could not be identified.');

  const boxes = programBoxes(form);
  if (!boxes.ok) return boxes;
  const parsed = CertifiedProgramUpdateSchema.safeParse(boxes.data);
  if (!parsed.success) return refused(parsed.error, 'Those changes could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/certified-programs/${encodeURIComponent(id.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those changes could not be saved.');
  }
  revalidatePath(programPath(id.data));
  revalidatePath(CPP_PATH);
  refresh();
  return success({ id: id.data });
}

/** Open or close a program — the pressed button is the action. */
export async function transitionProgramAction(
  _previous: ActionResult<ProgramSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ProgramSaved>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('programId'));
  if (!id.success) return failure('That program could not be identified.');
  const parsed = CertifiedProgramTransitionSchema.safeParse({ action: form.get('action') });
  if (!parsed.success) return failure('That is not a change this page can make.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/certified-programs/${encodeURIComponent(id.data)}/status`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The program could not be changed.');
  }
  revalidatePath(CPP_PATH);
  redirect(href(programPath(id.data), OUTCOME_OF_PROGRAM_ACTION[parsed.data.action]));
}

/**
 * Record one audit: a result for every criterion the form drew (`result.<key>`
 * radios, `note.<key>` boxes). Append-only — it can never be edited.
 */
export async function recordAuditAction(
  _previous: ActionResult<ProgramSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ProgramSaved>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('certificationId'));
  if (!id.success) return failure('That application could not be identified.');

  const keys = form.getAll('criterionKey').filter((key): key is string => typeof key === 'string');
  const unanswered = keys.filter(
    (key) => !['pass', 'fail'].includes(String(form.get(`result.${key}`))),
  );
  if (unanswered.length > 0) {
    return failure('Every criterion needs a result.', {
      fieldErrors: unanswered.map((key) => ({
        path: `result.${key}`,
        code: 'required',
        message: 'Choose passed or failed.',
      })),
      code: 'validation_failed',
    });
  }
  const parsed = CertificationAuditInputSchema.safeParse({
    results: keys.map((key) => ({
      criterionKey: key,
      passed: form.get(`result.${key}`) === 'pass',
      note: text(form, `note.${key}`) ?? null,
    })),
    note: text(form, 'note') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That audit could not be recorded.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/certifications/${encodeURIComponent(id.data)}/audits`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That audit could not be recorded.');
  }
  revalidatePath(APPLICATIONS_PATH);
  redirect(href(applicationPath(id.data), 'audited'));
}

/** Review, certify, reject, suspend, reinstate or revoke. */
export async function decideCertificationAction(
  _previous: ActionResult<ProgramSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ProgramSaved>> {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('certificationId'));
  if (!id.success) return failure('That application could not be identified.');
  const parsed = CertificationDecisionInputSchema.safeParse({
    action: form.get('action'),
    reason: text(form, 'reason') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That decision could not be made.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/certifications/${encodeURIComponent(id.data)}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That decision could not be made.');
  }
  revalidatePath(APPLICATIONS_PATH);
  redirect(href(applicationPath(id.data), OUTCOME_OF_DECISION[parsed.data.action]));
}

/**
 * Answer a disputed commission. Upholding names the value the job should be
 * charged on, typed in the job's own currency; rejecting keeps it.
 */
export async function resolveDisputeAction(
  _previous: ActionResult<ProgramSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ProgramSaved>> {
  const guard = await authorise(form, FINANCE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('jobId'));
  if (!id.success) return failure('That job could not be identified.');
  const outcome = form.get('outcome');
  const currency = text(form, 'currency') ?? '';

  let valueMinor: number | null = null;
  if (outcome === 'upheld') {
    const typed = text(form, 'value') ?? '';
    valueMinor = minorUnitsOf(typed, currency);
    if (valueMinor === null) {
      return failure('Upholding names the value the job should be charged on.', {
        fieldErrors: [
          {
            path: 'valueMinor',
            code: 'invalid',
            message: `A plain amount in ${currency || 'the job’s currency'}, e.g. 120.00 — 0 waives the commission.`,
          },
        ],
        code: 'validation_failed',
      });
    }
  }
  const parsed = ReferralDisputeResolutionSchema.safeParse({
    outcome,
    valueMinor,
    note: text(form, 'note') ?? '',
  });
  if (!parsed.success) return refused(parsed.error, 'That answer could not be given.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/referral-jobs/${encodeURIComponent(id.data)}/resolution`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That answer could not be given.');
  }
  revalidatePath(REFERRAL_JOBS_PATH);
  revalidatePath(STATEMENTS_PATH);
  redirect(
    href(referralJobPath(id.data), parsed.data.outcome === 'upheld' ? 'upheld' : 'dismissed'),
  );
}

/* ------------------------------------------------------------------ helpers */

interface ProgramBoxes {
  readonly name: string;
  readonly description: string | null;
  readonly badgeLabel: string;
  readonly criteria: unknown;
  readonly estimates: unknown;
}

/**
 * The boxes a create and an edit share. Criteria frozen since the program
 * opened arrive as the stored list in a hidden JSON field and are sent back
 * exactly as stored — the service compares them, so a list rebuilt from text
 * would be refused as a change.
 */
function programBoxes(form: FormData): ActionResult<ProgramBoxes> {
  const frozen = form.get('criteriaJson');
  let criteria: unknown;
  if (typeof frozen === 'string') {
    const read = CertifiedCriterionSchema.array().safeParse(jsonOf(frozen));
    if (!read.success)
      return failure('The stored criteria could not be read back. Reload the page.');
    criteria = read.data;
  } else {
    criteria = criteriaFromText(String(form.get('criteria') ?? ''));
  }

  const { estimates, problems } = estimatesFromText(String(form.get('estimates') ?? ''));
  if (problems.length > 0) return lineProblems(problems);

  return success({
    name: text(form, 'name') ?? '',
    description: text(form, 'description') ?? null,
    badgeLabel: text(form, 'badgeLabel') ?? '',
    criteria,
    estimates,
  });
}

function jsonOf(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function lineProblems(problems: readonly LineProblem[]): ActionResult<never> {
  return failure('Some ranges could not be read.', {
    fieldErrors: problems.map((problem) => ({
      path: problem.path,
      code: 'invalid',
      message: problem.message,
    })),
    code: 'validation_failed',
  });
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function href(path: string, outcome: CppOutcome): Route {
  return `${path}?done=${outcome}` as Route;
}

/** A zod refusal with each issue on the control that holds it. */
function refused(error: z.ZodError, message: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => {
      const target = programErrorTarget(issue.path.join('.'), issue.message);
      return { path: target.path, code: issue.code, message: target.message };
    }),
    code: 'validation_failed',
  });
}

/**
 * An API refusal. The partners routes put their `{ path, message }` list in
 * `details.fieldErrors`, Nest's pipe puts `{ field, … }` there — both are read
 * (the P101h rule) and landed on their control.
 */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  const listed = error.envelope.details?.['fieldErrors'];
  const detailed: FieldError[] = Array.isArray(listed)
    ? listed.flatMap((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null) return [];
        const { path, field, code, message } = entry as Record<string, unknown>;
        const where = typeof path === 'string' ? path : typeof field === 'string' ? field : null;
        if (where === null || typeof message !== 'string') return [];
        const target = programErrorTarget(where, message);
        return [
          {
            path: target.path,
            code: typeof code === 'string' ? code : 'invalid',
            message: target.message,
          },
        ];
      })
    : [];
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailed],
    code: error.code,
  });
}
