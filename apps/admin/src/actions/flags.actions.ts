'use server';

/**
 * The Feature Flags console's writes (`FLAG-1`, feature map §37, §40 System).
 *
 * P31's first acceptance criterion runs through here: toggling a flag in the
 * manager must change what the **public** `/flags/evaluate` answers. The chain
 * is this action → `PUT /admin/flags/:key` → a `feature_flags` row and an
 * `admin_audit` row in one transaction → a `DEL flags:v1:<key>` that busts the
 * 60-second Redis cache → the next `/flags/evaluate` resolving differently.
 *
 * The cache invalidation is the API's, not this app's, and that is the right
 * place for it: a console is one of several things that can write a flag.
 *
 * ## Targeting is parsed here as well as at the API
 *
 * `FlagTargetingSchema` is the shared contract, so the editor's textarea is
 * validated against exactly what the server will apply. Without that, a
 * malformed rule becomes a 422 with a field path the operator has to map back
 * onto a JSON blob themselves — and a rule that *parses* but targets a
 * dimension that does not exist would silently match nobody, which is the worst
 * outcome a flag editor can produce.
 */

import { revalidatePath } from 'next/cache';
import {
  FlagStateSchema,
  FlagTargetingSchema,
  RolloutPercentSchema,
  isFlagKey,
  type FlagState,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/**
 * What the form submits.
 *
 * `targeting` arrives as the textarea's text and is parsed here, because a
 * `FormData` carries strings — an empty one means "everyone", which is the same
 * thing the API's DTO means by an omitted rule.
 */
const SetFlagFormSchema = z.object({
  key: z.string().refine(isFlagKey, 'That is not a catalogued flag key.'),
  state: FlagStateSchema,
  rolloutPct: RolloutPercentSchema,
  targeting: FlagTargetingSchema,
});

export interface FlagWriteResult {
  readonly key: string;
  readonly state: FlagState;
}

/** Set a flag's state, rollout percentage and targeting. */
export async function setFlagAction(
  _previous: ActionResult<FlagWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<FlagWriteResult>> {
  const guard = await authorise(form, 'permission.flag.edit');
  if (!guard.ok) return guard;

  const targeting = parseTargeting(form.get('targeting'));
  if (targeting === undefined) {
    return failure('Targeting must be a JSON object, or empty for everyone.', {
      fieldErrors: [{ path: 'targeting', code: 'invalid', message: 'Could not be read as JSON.' }],
      code: 'validation_failed',
    });
  }

  const parsed = SetFlagFormSchema.safeParse({
    key: form.get('key'),
    state: form.get('state'),
    // An empty percentage field is 0, which is what every state but `rollout`
    // means by it.
    rolloutPct: Number(form.get('rolloutPct') ?? 0),
    targeting,
  });
  if (!parsed.success) return fromZod(parsed.error, 'That flag could not be saved.');

  try {
    await apiFetch({
      method: 'PUT',
      path: `/admin/flags/${encodeURIComponent(parsed.data.key)}`,
      body: {
        state: parsed.data.state,
        rolloutPct: parsed.data.rolloutPct,
        targeting: parsed.data.targeting,
      },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    // Not `updateTag`: nothing here is cached (`api-client.ts` sends
    // `no-store`), and what has to change is the rendered list. Read-your-writes
    // matters — an operator who toggles a flag and sees the old state will
    // toggle it again.
    revalidatePath('/system/feature-flags');
    return success({ key: parsed.data.key, state: parsed.data.state });
  } catch (error) {
    return apiFailure(error, 'That flag could not be saved.');
  }
}

/**
 * Remove a flag's row, returning it to the catalogue default.
 *
 * Which is **off**. That is worth saying on the button rather than only here:
 * "reset" reads like "revert to normal", and for a flag normal is off.
 */
export async function clearFlagAction(
  _previous: ActionResult<FlagWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<FlagWriteResult>> {
  const guard = await authorise(form, 'permission.flag.edit');
  if (!guard.ok) return guard;

  const key = String(form.get('key') ?? '');
  if (!isFlagKey(key)) return failure('That is not a catalogued flag key.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/flags/${encodeURIComponent(key)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath('/system/feature-flags');
    return success({ key, state: 'disabled' });
  } catch (error) {
    return apiFailure(error, 'That flag could not be reset.');
  }
}

/**
 * The textarea's text as a targeting object, or `undefined` if it is not JSON.
 *
 * Empty is `{}` — "everyone" — because an omitted rule and an empty one mean
 * the same thing to the API, and making an operator type `{}` to mean "no
 * restriction" would be a trap.
 */
function parseTargeting(value: FormDataEntryValue | null): unknown {
  if (typeof value !== 'string' || value.trim().length === 0) return {};
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/** An API refusal as a failure the form can render. */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}
