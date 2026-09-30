'use server';

/**
 * The AI Receptionist console's writes (P99c · `AIP-1`; feature map §23
 * "Enable & configure"; the API is P99a's, ADR-133): save the settings (and
 * switch it on), switch it off, get and release the dedicated number, block
 * and unblock a caller.
 *
 * ## Every one re-reads `permission.reservation.manage` at this listing
 *
 * `authorise`, as every dashboard write does; the API re-asks
 * `RbacService.can` on the call that follows — the key every P99a route asks.
 *
 * ## Taking on work is gated, finishing it is not
 *
 * Saving settings and buying a number carry `@Requires('receptionist')`, and
 * the service asks the same key of the **owner's** plan (q868) with the
 * listing's categories — context `/me/can` does not have, so every form is
 * drawn and the refusal is the API's own sentence (P81b). Switching off,
 * releasing the number, reading and blocking carry nothing more (ADR-089 §2).
 *
 * ## Settings are read against what the API has now
 *
 * The save re-reads the settings first: `enabled` stays what the API says
 * unless the person pressed "Save and switch on", and the greetings the form
 * does not show go back unchanged (`lib/receptionist.ts`). A refusal's
 * `details.field` is mapped onto the control that was typed.
 *
 * ## A 5xx is worded by its status
 *
 * `AllExceptionsFilter` strips a 503's sentence (q680), and a number the
 * provider could not sell is exactly that — so the action says what it means:
 * nothing was bought.
 */

import { refresh, revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  ReceptionistNumberRequestSchema,
  ReceptionistNumberSchema,
  ReceptionistSettingsSchema,
  type ReceptionistNumber,
  type ReceptionistSettings,
} from '@jeiger/contracts';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise, type Authorised } from '@/actions/guard';
import {
  RECEPTIONIST_PERMISSION,
  parseReceptionistSettingsForm,
  receptionistFieldErrorsOf,
  receptionistPath,
  receptionistRefusalOf,
  type SettingsControls,
} from '@/lib/receptionist';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

/** A number the provider could not sell or release: the 503 carries no sentence (q680). */
const NUMBER_UNAVAILABLE =
  'The telephony provider could not do that just now. Nothing was bought or released — try again later.';

type Request = {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  body?: unknown;
  idempotencyKey?: string;
};

const base = (businessId: string): string =>
  `/businesses/${encodeURIComponent(businessId)}/receptionist`;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

async function call<T>(auth: Authorised, request: Request): Promise<T> {
  return apiFetch<T>({
    ...request,
    accessToken: auth.token,
    forward: await forwardedFromHeaders(),
  });
}

/** Expire the section and re-render the page the form is on (P88e). */
function inPlace(businessId: string): void {
  revalidatePath(receptionistPath(businessId), 'layout');
  refresh();
}

/** A 403 worded by its `can()` step, or `null` (`receptionistRefusalOf`). */
function gatedRefusal(error: unknown): ActionResult<never> | null {
  if (!(error instanceof ApiError)) return null;
  const reason = error.denyReason;
  const worded = receptionistRefusalOf(error.status, reason);
  return worded === null
    ? null
    : failure(worded, {
        code: error.code,
        ...(reason === undefined ? {} : { details: { reason } }),
      });
}

function settingsRefusal(error: unknown, controls: SettingsControls): ActionResult<never> {
  const gated = gatedRefusal(error);
  if (gated !== null) return gated;
  if (error instanceof ApiError && error.status < 500) {
    return failure(error.envelope.message, {
      code: error.code,
      fieldErrors: [
        ...error.fieldErrors,
        ...receptionistFieldErrorsOf(error.envelope.details, error.envelope.message, controls),
      ],
    });
  }
  return apiFailure(error);
}

/** Save the settings; "Save and switch on" also switches it on. */
export async function saveReceptionistSettings(
  _previous: ActionResult<ReceptionistSettings> | undefined,
  form: FormData,
): Promise<ActionResult<ReceptionistSettings>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, RECEPTIONIST_PERMISSION);
  if (!allowed.ok) return allowed;

  let stored: ReceptionistSettings;
  try {
    stored = ReceptionistSettingsSchema.parse(
      await call<unknown>(allowed.auth, { method: 'GET', path: base(businessId) }),
    );
  } catch (error) {
    return apiFailure(error);
  }

  const parsed = parseReceptionistSettingsForm(form, stored.settings);
  if (!parsed.ok) return parsed.failure;

  let saved: ReceptionistSettings;
  try {
    saved = ReceptionistSettingsSchema.parse(
      await call<unknown>(allowed.auth, {
        method: 'PUT',
        path: base(businessId),
        body: parsed.data,
      }),
    );
  } catch (error) {
    return settingsRefusal(error, parsed.controls);
  }
  inPlace(businessId);
  return success(saved);
}

/** Switch the receptionist off, keeping everything else. Never gated. */
export async function disableReceptionist(
  _previous: ActionResult<ReceptionistSettings> | undefined,
  form: FormData,
): Promise<ActionResult<ReceptionistSettings>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, RECEPTIONIST_PERMISSION);
  if (!allowed.ok) return allowed;
  let saved: ReceptionistSettings;
  try {
    saved = ReceptionistSettingsSchema.parse(
      await call<unknown>(allowed.auth, { method: 'POST', path: `${base(businessId)}/disable` }),
    );
  } catch (error) {
    return apiFailure(error);
  }
  inPlace(businessId);
  return success(saved);
}

/**
 * Buy the dedicated number. It costs money, so it carries the
 * `Idempotency-Key` the form minted when the person pressed the button and
 * reuses on a retry of the same area code (P56): a double-click is one number.
 */
export async function getReceptionistNumber(
  _previous: ActionResult<ReceptionistNumber> | undefined,
  form: FormData,
): Promise<ActionResult<ReceptionistNumber>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, RECEPTIONIST_PERMISSION);
  if (!allowed.ok) return allowed;

  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!key.success) return failure('Reload the page and try again.', { code: 'validation_failed' });

  const areaCode = field(form, 'areaCode').trim();
  const request = ReceptionistNumberRequestSchema.safeParse(
    areaCode.length === 0 ? {} : { areaCode: Number(areaCode) },
  );
  if (!request.success) return fromZod(request.error, 'Check the area code.');

  let number: ReceptionistNumber;
  try {
    number = ReceptionistNumberSchema.parse(
      await call<unknown>(allowed.auth, {
        method: 'POST',
        path: `${base(businessId)}/number`,
        body: request.data,
        idempotencyKey: key.data,
      }),
    );
  } catch (error) {
    if (error instanceof ApiError && error.status >= 500) {
      return failure(NUMBER_UNAVAILABLE, { code: 'unavailable' });
    }
    return gatedRefusal(error) ?? apiFailure(error);
  }
  inPlace(businessId);
  return success(number);
}

/** Give the number back to the provider. Never gated. */
export async function releaseReceptionistNumber(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, RECEPTIONIST_PERMISSION);
  if (!allowed.ok) return allowed;
  try {
    await call(allowed.auth, { method: 'POST', path: `${base(businessId)}/number/release` });
  } catch (error) {
    if (error instanceof ApiError && error.status >= 500) {
      return failure(NUMBER_UNAVAILABLE, { code: 'unavailable' });
    }
    return apiFailure(error);
  }
  inPlace(businessId);
  return success(null);
}

/** Refuse this call's caller from now on — or let them through again. Never gated. */
export async function setCallerBlocked(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const businessId = field(form, 'businessId');
  const allowed = await authorise(form, businessId, RECEPTIONIST_PERMISSION);
  if (!allowed.ok) return allowed;
  const verb = field(form, 'verb') === 'unblock' ? 'unblock' : 'block';
  try {
    await call(allowed.auth, {
      method: 'POST',
      path: `${base(businessId)}/calls/${encodeURIComponent(field(form, 'callId'))}/${verb}`,
    });
  } catch (error) {
    return apiFailure(error);
  }
  inPlace(businessId);
  return success(null);
}
