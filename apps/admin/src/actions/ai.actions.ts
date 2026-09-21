'use server';

/**
 * The AI console's writes (`AI-1`, feature map §33 · P84d · TASK-084d).
 *
 * Only prompts are written from this section. Every other rule it shows is a
 * `config` row or a flag with an audited editor already, and the kill switch
 * is one of them — `/admin/ai` offers no toggle, deliberately, so `ai.enabled`
 * has one write path and one audit trail.
 *
 * ## A version is immutable, so there is no edit and no delete
 *
 * The API's shape, and it is the right one: an edit is a **new version**, and
 * "stop using this" is a deactivation that leaves every version standing. So
 * three actions — create, activate, deactivate — and no fourth.
 *
 * `createPromptVersionAction` does **not** activate what it wrote. That is the
 * API's split and this console keeps it visible rather than helpfully collapsing
 * the two: a prompt is copy, copy reaches real people through a vendor that
 * charges for it, and "write it, read it back, then turn it on" is worth two
 * clicks. `previewPromptAction` is what makes the middle step real.
 *
 * ## Success navigates, because the form it came from disappears
 *
 * Activating a version removes the button that activated it, and deactivating
 * a key empties the row. A `<FormMessage>` on a control that unmounts reports
 * nothing (the P52/P83d rule), so each of these `redirect()`s to the page with
 * a **closed-list** outcome and the page renders the sentence. `PROMPT_OUTCOMES`
 * is that list, and it lives in `lib/ai-consoles.ts` because a `'use server'`
 * module may export only async functions.
 *
 * Creating a version is the exception: the form stays, the new version appears
 * beneath it, and the message is drawn where the operator is looking.
 */

import { redirect } from 'next/navigation';
import type { Route } from 'next';
import { revalidatePath } from 'next/cache';
import { AiPromptInputSchema, AiPromptKeySchema } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const PROMPTS_PATH = '/ai/models-prompts';
const PERMISSION = 'permission.ai.manage' as const;

/**
 * Write a new version of `key`. It is **not** activated — see the header.
 *
 * The body is parsed with `AiPromptInputSchema`, which is the schema the API
 * validates the same fields with, so a template over 100 000 characters or a
 * `dailyLimit` of zero is refused here with the field named rather than as a
 * 400 the operator has to interpret.
 */
export async function createPromptVersionAction(
  _previous: ActionResult<{ readonly key: string; readonly version: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly key: string; readonly version: number }>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const key = AiPromptKeySchema.safeParse(text(form, 'key'));
  if (!key.success) {
    return failure('A prompt key is dotted lower_snake_case, like `event.description`.', {
      fieldErrors: [{ path: 'key', code: 'invalid', message: 'Dotted lower_snake_case.' }],
      code: 'validation_failed',
    });
  }

  const json = objectField(form, 'params');
  if (json === INVALID) return jsonFailure('params');
  const guardrails = objectField(form, 'guardrails');
  if (guardrails === INVALID) return jsonFailure('guardrails');

  /*
   * `featureKey` is a **checkbox plus a value**, not an empty text box.
   *
   * `null` is a real answer here (a prompt no plan sells and no person
   * triggers — a nightly digest has no account, so a key would refuse every
   * call at `can()`'s `plan` step, q592). An empty text box cannot tell
   * "deliberately ungated" from "not filled in yet", and the difference
   * decides whether a prompt is reachable at all. So the form asks, and the
   * page warns when the answer is `null` for a prompt somebody triggers.
   */
  const gated = form.get('gated') === 'true';
  const featureKey = gated ? (text(form, 'featureKey') ?? null) : null;

  const parsed = AiPromptInputSchema.safeParse({
    description: text(form, 'description') ?? null,
    capability: form.get('capability'),
    template: form.get('template'),
    model: text(form, 'model') ?? null,
    ...(json === undefined ? {} : { params: json }),
    ...(guardrails === undefined ? {} : { guardrails }),
    featureKey,
    planRequired: text(form, 'planRequired') ?? null,
    dailyLimit: numberField(form, 'dailyLimit'),
    tokenLimit: numberField(form, 'tokenLimit'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That prompt could not be saved.');

  try {
    const written = await apiFetch<{ readonly version: number }>({
      method: 'POST',
      path: `/admin/ai/prompts/${encodeURIComponent(key.data)}/versions`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    revalidatePath(PROMPTS_PATH);
    revalidatePath(`${PROMPTS_PATH}/${key.data}`);
    return success({ key: key.data, version: written.version });
  } catch (error) {
    return apiFailure(error, 'That prompt could not be saved.');
  }
}

/** Make one version the active one for its key. Redirects — see the header. */
export async function activatePromptAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const id = z.uuid().safeParse(form.get('id'));
  if (!id.success) return failure('That version could not be identified.');
  const key = AiPromptKeySchema.safeParse(text(form, 'key'));

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/ai/prompts/versions/${id.data}/activate`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That version could not be turned on.');
  }

  revalidatePath(PROMPTS_PATH);
  if (key.success) revalidatePath(`${PROMPTS_PATH}/${key.data}`);
  redirect(outcomeHref(key.success ? key.data : undefined, 'activated'));
}

/** Leave `key` with no active version. Its history stands. Redirects. */
export async function deactivatePromptAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const key = AiPromptKeySchema.safeParse(text(form, 'key'));
  if (!key.success) return failure('That prompt could not be identified.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/admin/ai/prompts/${encodeURIComponent(key.data)}/active`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That prompt could not be turned off.');
  }

  revalidatePath(PROMPTS_PATH);
  revalidatePath(`${PROMPTS_PATH}/${key.data}`);
  redirect(outcomeHref(key.data, 'deactivated'));
}

/**
 * Render the active prompt with values, as the model would receive it.
 *
 * This is the one action whose whole point is its answer, so it returns rather
 * than redirects. What comes back is **after PII scrubbing**, and the counts
 * say how many of each kind were removed and never what — which is the same
 * discipline `ai_usage_daily` keeps: the console is allowed to know that a
 * prompt is expensive and never what anybody wrote.
 */
export async function previewPromptAction(
  _previous: ActionResult<unknown> | undefined,
  form: FormData,
): Promise<ActionResult<unknown>> {
  const guard = await authorise(form, PERMISSION);
  if (!guard.ok) return guard;

  const key = AiPromptKeySchema.safeParse(text(form, 'key'));
  if (!key.success) return failure('That prompt could not be identified.');

  const variables = objectField(form, 'variables');
  if (variables === INVALID) return jsonFailure('variables');

  try {
    const preview = await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/ai/prompts/${encodeURIComponent(key.data)}/preview`,
      body: { variables: variables ?? {} },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    return success(preview);
  } catch (error) {
    return apiFailure(error, 'That prompt could not be rendered.');
  }
}

/* ------------------------------------------------------------------ shared */

function outcomeHref(key: string | undefined, outcome: string): Route {
  const base = key === undefined ? PROMPTS_PATH : `${PROMPTS_PATH}/${encodeURIComponent(key)}`;
  return `${base}?decided=${outcome}` as Route;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function numberField(form: FormData, name: string): number | null {
  const value = text(form, name);
  if (value === undefined) return null;
  const parsed = Number(value);
  // `Number('')` is 0 and `Number(null)` is 0 — P83d's trap. `text` has
  // already turned both into `undefined`, so what is left is a real answer or
  // a typo, and a typo must not become a limit of zero.
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

const INVALID = Symbol('invalid-json');

function objectField(
  form: FormData,
  name: string,
): Record<string, unknown> | undefined | typeof INVALID {
  const value = text(form, name);
  if (value === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return INVALID;
    return parsed as Record<string, unknown>;
  } catch {
    return INVALID;
  }
}

function jsonFailure(field: string): ActionResult<never> {
  return failure(`${field} must be a JSON object.`, {
    fieldErrors: [{ path: field, code: 'invalid', message: 'Expected a JSON object.' }],
    code: 'validation_failed',
  });
}
