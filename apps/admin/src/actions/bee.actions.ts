'use server';

/**
 * Dating ▸ Bee/Experiments' writes (TASK-105d · `DATE-7`; ADR-161 §4). Two
 * families of key, because the API asks two:
 *
 * - **the questionnaire** is catalogue copy — `permission.catalog.edit`
 *   (write a draft, edit, publish, retire, delete a draft);
 * - **the cohort** is `bee_pilot`'s flag targeting — `permission.flag.edit`
 *   (invite, take off the list, set the countries).
 *
 * Each box is parsed with the contracts' write schema before any request,
 * and a refusal on an option lands on the option textarea with its line
 * (`questionErrorTarget`). A question's create, transition and delete
 * redirect with a closed-list outcome; an edit and every cohort write stay on
 * the page (`revalidatePath` + `refresh()`).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  AdminBeeCountriesInputSchema,
  AdminBeeInviteInputSchema,
  BeeQuestionActionSchema,
  BeeQuestionInputSchema,
  BeeQuestionKeySchema,
  BeeQuestionUpdateSchema,
  type FieldError,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  BEE_CONSOLE_PATH,
  BEE_EDITOR_LOCALES,
  BEE_QUESTIONS_PATH,
  OUTCOME_OF_QUESTION_ACTION,
  beeQuestionPath,
  countriesFromText,
  extraLocalesFromField,
  optionsFromText,
  promptFrom,
  questionErrorTarget,
  userIdsFromText,
  type BeeOutcome,
} from '@/lib/bee-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const CATALOG_EDIT = 'permission.catalog.edit';
const FLAG_EDIT = 'permission.flag.edit';

export interface BeeSaved {
  readonly key: string;
}

export interface CohortSaved {
  readonly members: number;
}

/* ------------------------------------------------------------ questionnaire */

export async function createBeeQuestionAction(
  _previous: ActionResult<BeeSaved> | undefined,
  form: FormData,
): Promise<ActionResult<BeeSaved>> {
  const guard = await authorise(form, CATALOG_EDIT);
  if (!guard.ok) return guard;

  const parsed = BeeQuestionInputSchema.safeParse({
    key: text(form, 'key') ?? '',
    ...questionFields(form),
  });
  if (!parsed.success) return refused(parsed.error, 'That question could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/dating/bee/questions',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That question could not be saved.');
  }
  revalidatePath(BEE_QUESTIONS_PATH);
  revalidatePath(BEE_CONSOLE_PATH);
  redirect(questionHref(parsed.data.key, 'created'));
}

export async function updateBeeQuestionAction(
  _previous: ActionResult<BeeSaved> | undefined,
  form: FormData,
): Promise<ActionResult<BeeSaved>> {
  const guard = await authorise(form, CATALOG_EDIT);
  if (!guard.ok) return guard;

  const key = BeeQuestionKeySchema.safeParse(form.get('key'));
  if (!key.success) return failure('That question could not be identified.');

  const parsed = BeeQuestionUpdateSchema.safeParse(questionFields(form));
  if (!parsed.success) return refused(parsed.error, 'Those changes could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/dating/bee/questions/${encodeURIComponent(key.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those changes could not be saved.');
  }
  revalidatePath(beeQuestionPath(key.data));
  revalidatePath(BEE_QUESTIONS_PATH);
  refresh();
  return success({ key: key.data });
}

export async function transitionBeeQuestionAction(
  _previous: ActionResult<BeeSaved> | undefined,
  form: FormData,
): Promise<ActionResult<BeeSaved>> {
  const guard = await authorise(form, CATALOG_EDIT);
  if (!guard.ok) return guard;

  const key = BeeQuestionKeySchema.safeParse(form.get('key'));
  const action = BeeQuestionActionSchema.safeParse(form.get('action'));
  if (!key.success || !action.success) return failure('That is not a change this page can make.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/dating/bee/questions/${encodeURIComponent(key.data)}/status`,
      body: { action: action.data },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The question could not be changed.');
  }
  revalidatePath(BEE_QUESTIONS_PATH);
  revalidatePath(BEE_CONSOLE_PATH);
  revalidatePath(beeQuestionPath(key.data));
  redirect(questionHref(key.data, OUTCOME_OF_QUESTION_ACTION[action.data]));
}

export async function deleteBeeQuestionAction(
  _previous: ActionResult<BeeSaved> | undefined,
  form: FormData,
): Promise<ActionResult<BeeSaved>> {
  const guard = await authorise(form, CATALOG_EDIT);
  if (!guard.ok) return guard;

  const key = BeeQuestionKeySchema.safeParse(form.get('key'));
  if (!key.success) return failure('That question could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/dating/bee/questions/${encodeURIComponent(key.data)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The draft could not be deleted.');
  }
  revalidatePath(BEE_QUESTIONS_PATH);
  revalidatePath(BEE_CONSOLE_PATH);
  redirect(questionHref(undefined, 'deleted'));
}

/* ------------------------------------------------------------------ cohort */

export async function inviteToBeeAction(
  _previous: ActionResult<CohortSaved> | undefined,
  form: FormData,
): Promise<ActionResult<CohortSaved>> {
  const guard = await authorise(form, FLAG_EDIT);
  if (!guard.ok) return guard;

  const parsed = AdminBeeInviteInputSchema.safeParse({
    userIds: userIdsFromText(String(form.get('userIds') ?? '')),
  });
  if (!parsed.success) {
    return cohortRefused(parsed.error, 'userIds', 'Paste one to a hundred account ids.');
  }
  return cohortWrite(guard.auth.token, {
    method: 'POST',
    path: '/admin/dating/bee/cohort/members',
    body: parsed.data,
  });
}

export async function uninviteFromBeeAction(
  _previous: ActionResult<CohortSaved> | undefined,
  form: FormData,
): Promise<ActionResult<CohortSaved>> {
  const guard = await authorise(form, FLAG_EDIT);
  if (!guard.ok) return guard;

  const userId = z.uuid().safeParse(form.get('userId'));
  if (!userId.success) return failure('That person could not be identified.');
  return cohortWrite(guard.auth.token, {
    method: 'DELETE',
    path: `/admin/dating/bee/cohort/members/${userId.data}`,
  });
}

export async function setBeeCountriesAction(
  _previous: ActionResult<CohortSaved> | undefined,
  form: FormData,
): Promise<ActionResult<CohortSaved>> {
  const guard = await authorise(form, FLAG_EDIT);
  if (!guard.ok) return guard;

  const parsed = AdminBeeCountriesInputSchema.safeParse({
    countries: countriesFromText(String(form.get('countries') ?? '')),
  });
  if (!parsed.success) {
    return cohortRefused(parsed.error, 'countries', 'Those countries could not be saved.');
  }
  return cohortWrite(guard.auth.token, {
    method: 'PUT',
    path: '/admin/dating/bee/cohort/countries',
    body: parsed.data,
  });
}

/* ------------------------------------------------------------------ helpers */

/** The editable fields from the editor's boxes, the extra languages merged back. */
function questionFields(form: FormData): Record<string, unknown> {
  const extras = extraLocalesFromField(form.get('extraLocales'));
  const position = text(form, 'position');
  return {
    kind: text(form, 'kind') ?? '',
    prompt: promptFrom(
      Object.fromEntries(
        BEE_EDITOR_LOCALES.map((locale) => [locale, text(form, `prompt.${locale}`)]),
      ),
      extras,
    ),
    options: optionsFromText(String(form.get('options') ?? ''), extras),
    // A Radix checkbox posts "on" when ticked and nothing when not.
    required: form.get('required') === 'on',
    position: position === undefined ? Number.NaN : Number(position),
  };
}

async function cohortWrite(
  token: string,
  request: {
    readonly method: 'POST' | 'PUT' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
  },
): Promise<ActionResult<CohortSaved>> {
  let members: number;
  try {
    const cohort = await apiFetch<{ members?: unknown[] }>({
      ...request,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    members = Array.isArray(cohort.members) ? cohort.members.length : 0;
  } catch (error) {
    return apiFailure(error, 'The invite list could not be changed.');
  }
  revalidatePath(BEE_CONSOLE_PATH);
  refresh();
  return success({ members });
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function questionHref(key: string | undefined, outcome: BeeOutcome): Route {
  return `${key === undefined ? BEE_QUESTIONS_PATH : beeQuestionPath(key)}?done=${outcome}` as Route;
}

function refused(error: z.ZodError, message: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => ({
      ...questionErrorTarget(issue.path.join('.'), issue.message),
      code: issue.code,
    })),
    code: 'validation_failed',
  });
}

/** A cohort box is one control, so every issue lands on it. */
function cohortRefused(error: z.ZodError, path: string, message: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => {
      const index = issue.path[1];
      return {
        path,
        code: issue.code,
        message: typeof index === 'number' ? `Entry ${index + 1}: ${issue.message}` : issue.message,
      };
    }),
    code: 'validation_failed',
  });
}

/** An API refusal; the Bee routes put `{ field, … }` in `details.fieldErrors`. */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  const listed = error.envelope.details?.['fieldErrors'];
  const detailed: FieldError[] = Array.isArray(listed)
    ? listed.flatMap((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null) return [];
        const { path, field, code, message } = entry as Record<string, unknown>;
        const where = typeof field === 'string' ? field : typeof path === 'string' ? path : null;
        return where !== null && typeof message === 'string'
          ? [
              {
                ...questionErrorTarget(where, message),
                code: typeof code === 'string' ? code : 'invalid',
              },
            ]
          : [];
      })
    : [];
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailed],
    code: error.code,
  });
}
