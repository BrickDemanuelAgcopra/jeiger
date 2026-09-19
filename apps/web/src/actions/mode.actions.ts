'use server';

/**
 * The Date Mode toggle (`AUTH-5`, feature map §1 "Modes: Date Mode on/off").
 *
 * ## No `can()` check here, and that is deliberate
 *
 * `me-dating-mode.controller.ts` explains it for the API side: `@Requires` runs
 * the PDD §6 pipeline whose *third step* is mode eligibility, so gating the
 * toggle that sets the mode on the mode would be circular. The precondition is
 * a verified phone number and the API enforces it — a 403 with
 * `reason: "mode"` and `blockedReason: "phone_unverified"`.
 *
 * The settings screen does not have to provoke that failure to know: the read
 * endpoint carries `canEnable` and `blockedReason`, so the control renders
 * disabled with the right explanation *before* anybody clicks it. That is why
 * this module has a read action as well as a write one.
 *
 * ## `updateTag`, not `revalidateTag`
 *
 * Next 16 split the two: `revalidateTag` takes a `cacheLife` profile and gives
 * stale-while-revalidate, while `updateTag` is the Server-Actions-only form
 * with read-your-writes semantics. Somebody who just turned Date Mode on must
 * see it on when the page re-renders — a stale "off" for even one render looks
 * like the toggle failed. So: `updateTag`.
 */

import { updateTag } from 'next/cache';
import { DatingModeUpdateRequestSchema, type DatingModeResponse } from '@jeiger/contracts';

import { apiFetch, ApiError } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { CACHE_TAGS } from '@/lib/server/cached';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import { failure, success, type ActionResult } from '@/actions/action-result';

/** Read the toggle and everything the screen needs to explain it. */
export async function readDatingMode(): Promise<DatingModeResponse | undefined> {
  const token = await accessToken();
  if (token === undefined) return undefined;

  try {
    return await apiFetch<DatingModeResponse>({
      forward: await forwardedFromHeaders(),
      path: '/me/mode/dating',
      accessToken: token,
    });
  } catch {
    // A settings page that cannot read one section renders the rest. The
    // section itself shows nothing rather than a wrong state.
    return undefined;
  }
}

/**
 * Turn Date Mode on or off.
 *
 * Idempotent on the API side — "setting it to what it already is changes
 * nothing and publishes no event" — so a double-submit is harmless.
 */
export async function setDatingModeAction(
  _previous: ActionResult<DatingModeResponse> | undefined,
  form: FormData,
): Promise<ActionResult<DatingModeResponse>> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  // Step 3 of the four: the auth check inside the action. A Server Action is a
  // public POST endpoint, and the fact that its only caller sits on a protected
  // page protects nothing.
  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in again.', { code: 'unauthenticated' });
  }

  const parsed = DatingModeUpdateRequestSchema.safeParse({ enabled: form.get('enabled') === 'on' });
  if (!parsed.success) return failure('That change could not be saved.');

  try {
    const next = await apiFetch<DatingModeResponse>({
      forward: await forwardedFromHeaders(),
      method: 'PUT',
      path: '/me/mode/dating',
      body: parsed.data,
      accessToken: token,
    });

    // Read-your-writes: the toggle must render in its new state immediately.
    updateTag(CACHE_TAGS.datingMode);
    return success(next);
  } catch (error) {
    if (error instanceof ApiError && error.denyReason === 'mode') {
      /*
       * The one refusal worth its own copy. `blockedReason` names the missing
       * precondition, and telling somebody "add a phone number" is actionable
       * in a way that "forbidden" is not.
       */
      // P72: the region may make a photo verification the precondition instead
      // (`blockedReason: "selfie_unverified"`, P70), and the sentence has to
      // name the one that is actually missing.
      return error.envelope.details?.['blockedReason'] === 'selfie_unverified'
        ? failure('Verify your photo to turn on Date Mode here.', { code: 'forbidden' })
        : failure('Add and verify a phone number to turn on Date Mode.', { code: 'forbidden' });
    }
    if (error instanceof ApiError) {
      return failure(error.envelope.message, { code: error.code });
    }
    return failure('That change could not be saved.');
  }
}
