'use server';

/**
 * Paying a cost-share share (P77 · TASK-077b · `CS-8`, `PAY-3`; ADR-085 §4).
 *
 * One write in two doors, as the invitation form has (P53): the **link**
 * (`POST /pay/:chargeId/intent`, the token in the form body, no session — a
 * payer invited by address has none) and the **app** (`POST
 * /me/settlements/charges/:chargeId/intent`, the session). Each answers the
 * Stripe **client secret** for Elements; the share is paid when the API hears
 * so on its webhook, never on this answer.
 *
 * The `Idempotency-Key` is minted by the form **when the person commits** and
 * reused on a retry (P56). The API reuses an intent the payer already opened,
 * so a second tab confirms the same thing.
 */

import { z } from 'zod';
import {
  IdSchema,
  PayIntentResultSchema,
  SettlementPayTokenSchema,
  type PayIntentResult,
} from '@jeiger/contracts';

import { ApiError, apiFetch, type ApiRequest } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';

const IdempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_.:-]{8,255}$/u);

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

async function checked(form: FormData): Promise<ActionFailure | undefined> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  return undefined;
}

/** The API's refusal, keeping its reason (`already_paid`, `closed`, `not_payable_yet`…). */
function fromApi(error: unknown): ActionFailure {
  /*
   * TASK-156: a 503 is the API saying card payments cannot be taken (Stripe
   * not configured, or Stripe failing) — `mapSettlementError`. The exception
   * filter drops a 5xx's reason before it leaves the API, so the status is
   * what is left to read, and the pay form words `not_configured` itself
   * instead of showing "An unexpected error occurred."
   */
  if (error instanceof ApiError && error.status === 503) {
    return failure('Card payments are not available on this site yet.', {
      code: 'not_configured',
    });
  }
  if (error instanceof ApiError) {
    return failure(error.envelope.message || 'This payment could not be started.', {
      code: error.denyReason ?? error.code,
    });
  }
  return failure('This payment could not be started.');
}

/** `POST /pay/:chargeId/intent` or `POST /me/settlements/charges/:chargeId/intent`. */
export async function openSharePayment(
  _previous: ActionResult<PayIntentResult> | undefined,
  form: FormData,
): Promise<ActionResult<PayIntentResult>> {
  const refused = await checked(form);
  if (refused !== undefined) return refused;

  const chargeId = IdSchema.safeParse(field(form, 'chargeId'));
  const key = IdempotencyKeySchema.safeParse(field(form, 'idempotencyKey'));
  if (!chargeId.success || !key.success) {
    return failure('This payment could not be started. Reload the page and try again.');
  }

  const mode = field(form, 'mode');
  let request: ApiRequest;
  if (mode === 'link') {
    const token = SettlementPayTokenSchema.safeParse(field(form, 'token'));
    if (!token.success) return failure('This payment link is not valid.', { code: 'not_found' });
    request = {
      method: 'POST',
      path: `/pay/${encodeURIComponent(chargeId.data)}/intent`,
      body: { token: token.data },
      forward: await forwardedFromHeaders(),
      idempotencyKey: key.data,
    };
  } else {
    const session = await accessToken();
    if (session === undefined) {
      return failure('Please sign in to do that.', { code: 'unauthenticated' });
    }
    request = {
      method: 'POST',
      path: `/me/settlements/charges/${encodeURIComponent(chargeId.data)}/intent`,
      accessToken: session,
      forward: await forwardedFromHeaders(),
      idempotencyKey: key.data,
    };
  }

  try {
    return success(PayIntentResultSchema.parse(await apiFetch<unknown>(request)));
  } catch (error) {
    return fromApi(error);
  }
}
