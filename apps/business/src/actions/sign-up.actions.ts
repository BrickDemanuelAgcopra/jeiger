'use server';

/**
 * Create a business account on business.jeiger.com (`AUTH-1`, TASK-198; PRD
 * §12 q1305, q1306 = Option A).
 *
 * ## One JEIGER account, whichever site made it
 *
 * There is no business account type to create: the dashboard registers the
 * same account `jeiger.com` does, through the same `POST /auth/register` — same
 * password policy (`PasswordSchema` plus `security.password_min_length`), same
 * throttle, same verification email — and what makes somebody a business is the
 * listing they then add or claim (q1306: business capabilities resolve from the
 * business being acted on, not from a flag on the account). No new table, no
 * migration, no `signup_surface` column. So the account made here signs in on
 * the consumer site, and the reverse.
 *
 * ## An address already registered is told to sign in, in one sentence
 *
 * `409` is the API's `EmailAlreadyRegisteredError`. The sentence is the same
 * whatever kind of account holds the address (q1305): the sign-up form must not
 * become a way to learn what somebody uses JEIGER for. The form then shows the
 * sign-in form inline, the address still filled from what was typed and
 * `next=/start`, so the person lands where a new account would have. The
 * address never goes into a URL: ingress logs and browser history would keep
 * it (prod operator, 2026-10-27).
 *
 * ## Then `/start`, the Add / Claim page that already exists
 *
 * A brand-new account has no listing, and `/start` is the screen for exactly
 * that. `redirect()` is outside the `try` for `session.actions.ts`'s reason.
 */

import { redirect } from 'next/navigation';
import { RegisterRequestSchema } from '@jeiger/contracts';

import { failure, fromZod, type ActionResult } from '@/actions/action-result';
import { ONBOARDING_PATH } from '@/lib/routes';
import { EMAIL_TAKEN } from '@/lib/sign-up';
import { ApiError, apiFetch, CREDENTIAL_TIMEOUT_MS } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { writeSession, type ApiSession } from '@/lib/server/session';

export async function signUpAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const displayName = field(form, 'displayName');
  const parsed = RegisterRequestSchema.safeParse({
    email: field(form, 'email'),
    password: form.get('password'),
    ...(displayName === undefined ? {} : { displayName }),
    device: { platform: 'web' as const },
  });
  if (!parsed.success) return fromZod(parsed.error, 'Check the fields below.');
  // Beside the schema, as the consumer register does: the API's DTO takes it
  // and `RegisterRequestSchema` is `.strict()`. Absent while the provider is `none`.
  const captchaToken = field(form, 'captchaToken');

  try {
    const session = await apiFetch<ApiSession>({
      method: 'POST',
      path: '/auth/register',
      body: { ...parsed.data, ...(captchaToken === undefined ? {} : { captchaToken }) },
      forward: await forwardedFromHeaders(),
      // Argon2id is deliberately expensive (`session.actions.ts`).
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
    });
    await writeSession(session);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      return failure(
        'You already have a JEIGER account with this email. Sign in with that account.',
        { code: EMAIL_TAKEN },
      );
    }
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
    }
    return failure('That account could not be created. Please try again.');
  }

  redirect(ONBOARDING_PATH);
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}
