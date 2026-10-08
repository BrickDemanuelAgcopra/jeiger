'use server';

/**
 * API Plans & Metering ▸ SDK licences' writes (TASK-107j · `MON-4`; ADR-172).
 * The API audits each in the transaction that makes it.
 *
 * Every write asks `permission.api.manage` (PRD §12 q1188), the API Plans
 * write — the admin controller's `SDK_ADMIN_WRITE`.
 *
 * The boxes are parsed with the **contracts' own write schemas** before a
 * request is made, so most refusals land on their box in a sentence (P106g);
 * the API still judges the state (`invalid_transition`, `licensee_not_active`,
 * `licence_ended`, `not_licensee`, `already_revoked`, the `sdk_licensing`
 * flag), and its refusal is shown as it words it.
 *
 * Nothing here mints a key (q1199) and nothing writes a bill: an invoice is
 * raised by the run, declared and paid by the licensee (ADR-173).
 *
 * Every write changes what the licence page draws, so each `redirect()`s with
 * a closed-list outcome (`?done=`) — a refresh after a returned success left a
 * list stale (the admin e2e rule).
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import type { Route } from 'next';
import {
  IdSchema,
  SdkLicenceInputSchema,
  SdkLicenceSchema,
  SdkLicenceTransitionSchema,
  SdkLicenceUpdateSchema,
  sdkLicenceActionNeedsReason,
  type FieldError,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { failure, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import {
  OUTCOME_OF_SDK_ACTION,
  SDK_LICENCE_ACTION_LABELS,
  SDK_LICENCES_PATH,
  enginesOf,
  sdkLicencePath,
  type SdkOutcome,
} from '@/lib/sdk-licences';

const MANAGE = 'permission.api.manage';

export interface SdkSaved {
  readonly id: string;
}

type Result = Promise<ActionResult<SdkSaved>>;

/** Issue a licence (`draft`) to a licensee partner, then open its page. */
export async function createSdkLicenceAction(
  _previous: ActionResult<SdkSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const parsed = SdkLicenceInputSchema.safeParse({
    partnerId: text(form, 'partnerId') ?? '',
    ...terms(form),
  });
  if (!parsed.success) return refused(parsed.error, 'That licence could not be issued.');

  let created: string;
  try {
    const answer = await apiFetch<unknown>({
      method: 'POST',
      path: '/admin/sdk/licences',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
    const licence = SdkLicenceSchema.safeParse(answer);
    if (!licence.success) {
      revalidatePath(SDK_LICENCES_PATH);
      return failure('The licence was issued, but its answer could not be read. Reload the list.');
    }
    created = licence.data.id;
  } catch (error) {
    return apiFailure(error, 'That licence could not be issued.');
  }
  revalidatePath(SDK_LICENCES_PATH);
  redirect(href(sdkLicencePath(created), 'issued'));
}

/** Replace the terms — name, engines, rate limit and term. The licensee never changes. */
export async function updateSdkLicenceAction(
  _previous: ActionResult<SdkSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('licenceId'));
  if (!id.success) return failure('That licence could not be identified.');
  const parsed = SdkLicenceUpdateSchema.safeParse(terms(form));
  if (!parsed.success) return refused(parsed.error, 'Those terms could not be saved.');

  try {
    await apiFetch<unknown>({
      method: 'PUT',
      path: `/admin/sdk/licences/${encodeURIComponent(id.data)}`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'Those terms could not be saved.');
  }
  revalidatePath(SDK_LICENCES_PATH);
  redirect(href(sdkLicencePath(id.data), 'saved'));
}

/**
 * Activate, suspend, reinstate or end — the pressed button is the action.
 * Suspend and end need a reason (`sdkLicenceActionNeedsReason`, the list the
 * service refuses on), asked here before any request.
 */
export async function transitionSdkLicenceAction(
  _previous: ActionResult<SdkSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const id = IdSchema.safeParse(form.get('licenceId'));
  if (!id.success) return failure('That licence could not be identified.');
  const parsed = SdkLicenceTransitionSchema.safeParse({
    action: form.get('action'),
    reason: text(form, 'reason') ?? null,
  });
  if (!parsed.success) return refused(parsed.error, 'That is not a change this page can make.');
  if (sdkLicenceActionNeedsReason(parsed.data.action) && parsed.data.reason === null) {
    const verb = SDK_LICENCE_ACTION_LABELS[parsed.data.action].label.toLowerCase();
    return failure(`To ${verb} a licence, give a reason.`, {
      fieldErrors: [
        {
          path: 'reason',
          code: 'required',
          message: 'Say why — the licensee is told, and it is kept in the audit log.',
        },
      ],
      code: 'validation_failed',
    });
  }

  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/sdk/licences/${encodeURIComponent(id.data)}/status`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The licence could not be changed.');
  }
  revalidatePath(SDK_LICENCES_PATH);
  redirect(href(sdkLicencePath(id.data), OUTCOME_OF_SDK_ACTION[parsed.data.action]));
}

/** Revoke a licensee's key — the abuse control. The next call with it is a 401. */
export async function revokeSdkKeyAction(
  _previous: ActionResult<SdkSaved> | undefined,
  form: FormData,
): Result {
  const guard = await authorise(form, MANAGE);
  if (!guard.ok) return guard;

  const licenceId = IdSchema.safeParse(form.get('licenceId'));
  const keyId = IdSchema.safeParse(form.get('keyId'));
  if (!licenceId.success || !keyId.success) return failure('That key could not be identified.');
  try {
    await apiFetch<unknown>({
      method: 'POST',
      path: `/admin/sdk/licences/${encodeURIComponent(licenceId.data)}/keys/${encodeURIComponent(keyId.data)}/revoke`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'The key could not be revoked.');
  }
  redirect(href(sdkLicencePath(licenceId.data), 'key_revoked'));
}

/* ------------------------------------------------------------------ helpers */

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

/**
 * The terms boxes as the write schemas read them: the engines ticked, in
 * catalogue order; the rate limit a whole number (anything else stays text,
 * for the schema to refuse on its box); an empty last day is open-ended.
 */
function terms(form: FormData): Record<string, unknown> {
  const rate = text(form, 'rateLimitPerMinute') ?? '';
  return {
    name: text(form, 'name') ?? '',
    engines: enginesOf(form.getAll('engines')),
    rateLimitPerMinute: /^\d{1,9}$/u.test(rate) ? Number(rate) : rate,
    startsOn: text(form, 'startsOn') ?? '',
    endsOn: text(form, 'endsOn') ?? null,
  };
}

function href(path: string, outcome: SdkOutcome): Route {
  return `${path}?done=${outcome}` as Route;
}

/** One sentence per box, so a form never shows zod's "Too small: expected string…" (P106g). */
const BOX_SENTENCES: Readonly<Record<string, string>> = {
  partnerId: 'Choose the integration partner that holds the licence.',
  name: 'A name of 1 to 120 characters.',
  engines: 'Tick at least one engine.',
  rateLimitPerMinute: 'A whole number of calls a minute, from 1 to 100 000.',
  startsOn: 'The first day it is in force (UTC).',
  endsOn: 'The last day it is in force, not before the first — or empty for no end.',
  action: 'Choose a change this page offers.',
  reason: 'At most 1 000 characters.',
};

function refused(error: z.ZodError, message: string): ActionResult<never> {
  return failure(message, {
    fieldErrors: error.issues.map((issue) => {
      const path = issue.path[0] === undefined ? '' : String(issue.path[0]);
      return { path, code: issue.code, message: BOX_SENTENCES[path] ?? issue.message };
    }),
    code: 'validation_failed',
  });
}

/**
 * An API refusal. The SDK routes put their `{ path, message }` list in
 * `details.fieldErrors`, Nest's pipe puts `{ field, … }` there — both are read
 * (the P101h rule).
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
        return [{ path: where, code: typeof code === 'string' ? code : 'invalid', message }];
      })
    : [];
  return failure(error.envelope.message, {
    fieldErrors: [...error.fieldErrors, ...detailed],
    code: error.code,
  });
}
