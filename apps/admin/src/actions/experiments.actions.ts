'use server';

/**
 * System ▸ Experiments' writes (TASK-105d · `FLAG-1`; ADR-160). Every one
 * asks `permission.flag.edit` — the key `/admin/experiments` asks, because an
 * experiment runs inside a flag's audience — and the API audits each in the
 * transaction that makes it.
 *
 * The form's boxes are parsed with the **contracts' own write schemas**
 * (`ExperimentInputSchema` checks the variants against the surface, the
 * shares against 100%, the goal against what the surface can count), so most
 * refusals are named on their box before a request is made; the API still
 * judges the state (frozen arms, one live experiment per surface) under its
 * row lock, and its 409 is shown as it words it.
 *
 * A create, a transition and a delete each change which page or which
 * controls the operator should see, so they `redirect()` with a closed-list
 * outcome (`?done=`); an edit stays on the page (`revalidatePath` +
 * `refresh()`, the P85e rule) and keeps its boxes through a refusal (P88e).
 */

import { refresh, revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  ExperimentInputSchema,
  ExperimentKeySchema,
  ExperimentTransitionInputSchema,
  ExperimentUpdateSchema,
  FlagTargetingSchema,
  type FieldError,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  EXPERIMENTS_PATH,
  OUTCOME_OF_ACTION,
  WEIGHT_FIELD_PREFIX,
  experimentErrorPath,
  experimentPath,
  variantsFromBoxes,
  type ExperimentOutcome,
} from '@/lib/experiment-consoles';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const PERMISSION = 'permission.flag.edit';

export interface ExperimentSaved {
  readonly key: string;
}

/** Create a draft, then open it. */
export async function createExperimentAction(
  _previous: ActionResult<ExperimentSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ExperimentSaved>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const boxes = definitionBoxes(form);
  if (!boxes.ok) return boxes;
  const parsed = ExperimentInputSchema.safeParse({
    key: text(form, 'key') ?? '',
    surface: text(form, 'surface') ?? '',
    ...boxes.data,
  });
  if (!parsed.success) return refused(parsed.error, 'That experiment could not be created.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/experiments',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That experiment could not be created.');
  }
  revalidatePath(EXPERIMENTS_PATH);
  redirect(outcomeHref(parsed.data.key, 'created'));
}

/** Replace the editable fields; the page stays where it is. */
export async function updateExperimentAction(
  _previous: ActionResult<ExperimentSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ExperimentSaved>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const key = ExperimentKeySchema.safeParse(form.get('key'));
  if (!key.success) return failure('That experiment could not be identified.');

  const boxes = definitionBoxes(form);
  if (!boxes.ok) return boxes;
  const parsed = ExperimentUpdateSchema.safeParse(boxes.data);
  if (!parsed.success) return refused(parsed.error, 'Those changes could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/experiments/${encodeURIComponent(key.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those changes could not be saved.');
  }
  revalidatePath(experimentPath(key.data));
  revalidatePath(EXPERIMENTS_PATH);
  refresh();
  return success({ key: key.data });
}

/** Start, pause, resume or conclude — the pressed button is the action. */
export async function transitionExperimentAction(
  _previous: ActionResult<ExperimentSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ExperimentSaved>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const key = ExperimentKeySchema.safeParse(form.get('key'));
  if (!key.success) return failure('That experiment could not be identified.');

  const winner = text(form, 'winner');
  const parsed = ExperimentTransitionInputSchema.safeParse({
    action: form.get('action'),
    ...(winner === undefined ? {} : { winner }),
  });
  if (!parsed.success) return refused(parsed.error, 'That is not a change this page can make.');

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/experiments/${encodeURIComponent(key.data)}/status`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The experiment could not be changed.');
  }
  revalidatePath(EXPERIMENTS_PATH);
  revalidatePath(experimentPath(key.data));
  redirect(outcomeHref(key.data, OUTCOME_OF_ACTION[parsed.data.action]));
}

/** Delete a draft and go back to the list. */
export async function deleteExperimentAction(
  _previous: ActionResult<ExperimentSaved> | undefined,
  form: FormData,
): Promise<ActionResult<ExperimentSaved>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const key = ExperimentKeySchema.safeParse(form.get('key'));
  if (!key.success) return failure('That experiment could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/experiments/${encodeURIComponent(key.data)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The draft could not be deleted.');
  }
  revalidatePath(EXPERIMENTS_PATH);
  redirect(outcomeHref(undefined, 'deleted'));
}

/* ------------------------------------------------------------------ helpers */

interface DefinitionBoxes {
  readonly name: string;
  readonly description: string | null;
  readonly variants: { key: string; weightBps: number }[];
  readonly audience: unknown;
  readonly trafficPct: number;
  readonly goal: string | null;
}

/** The boxes a create and an edit share, read as the schemas expect them. */
function definitionBoxes(form: FormData): ActionResult<DefinitionBoxes> {
  const audience = parseAudience(form.get('audience'));
  if (audience === undefined) {
    return failure('The audience must be a JSON object, or empty for everyone the flag admits.', {
      fieldErrors: [{ path: 'audience', code: 'invalid', message: 'Could not be read as JSON.' }],
      code: 'validation_failed',
    });
  }
  const audienceParsed = FlagTargetingSchema.safeParse(audience);
  if (!audienceParsed.success) {
    return refused(
      audienceParsed.error,
      'The audience is not targeting a flag understands.',
      'audience',
    );
  }

  const weightBoxes = [...form.entries()].flatMap(([name, value]) =>
    name.startsWith(WEIGHT_FIELD_PREFIX) && typeof value === 'string'
      ? [[name.slice(WEIGHT_FIELD_PREFIX.length), value] as const]
      : [],
  );
  const { variants, invalid } = variantsFromBoxes(weightBoxes);
  if (invalid.length > 0) {
    return failure('Each share is a percentage with at most two decimals.', {
      fieldErrors: [
        {
          path: 'variants',
          code: 'invalid',
          message: `Not a percentage with at most two decimals: ${invalid.join(', ')}.`,
        },
      ],
      code: 'validation_failed',
    });
  }

  const traffic = text(form, 'trafficPct');
  const goal = text(form, 'goal');
  return success({
    name: text(form, 'name') ?? '',
    description: text(form, 'description') ?? null,
    variants,
    audience: audienceParsed.data,
    trafficPct: traffic === undefined ? Number.NaN : Number(traffic),
    goal: goal ?? null,
  });
}

/** The textarea as JSON; empty is `{}` — everyone the flag admits. */
function parseAudience(value: FormDataEntryValue | null): unknown {
  if (typeof value !== 'string' || value.trim().length === 0) return {};
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function outcomeHref(key: string | undefined, outcome: ExperimentOutcome): Route {
  return `${key === undefined ? EXPERIMENTS_PATH : experimentPath(key)}?done=${outcome}` as Route;
}

/** A zod refusal with each issue on the control that holds it. */
function refused(error: z.ZodError, message: string, prefix?: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => ({
      path: experimentErrorPath(
        [prefix, ...issue.path].filter((part) => part !== undefined).join('.'),
      ),
      code: issue.code,
      message: issue.message,
    })),
    code: 'validation_failed',
  });
}

/**
 * An API refusal. The experiments routes put their `{ path, message }` list
 * in `details.fieldErrors`, Nest's pipe puts `{ field, … }` there — both are
 * read (the P101h rule) and landed on their control.
 */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (!(error instanceof ApiError)) return failure(fallback);
  const listed = error.envelope.details?.['fieldErrors'];
  const detailed: FieldError[] = Array.isArray(listed)
    ? listed.flatMap((entry: unknown) => {
        if (typeof entry !== 'object' || entry === null) return [];
        const { path, field, code, message } = entry as Record<string, unknown>;
        const where = typeof path === 'string' ? path : typeof field === 'string' ? field : null;
        return where !== null && typeof message === 'string'
          ? [
              {
                path: experimentErrorPath(where),
                code: typeof code === 'string' ? code : 'invalid',
                message,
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
