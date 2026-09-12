'use server';

/**
 * The Users console's writes — enforcement and impersonation (`AUTH-7`, feature
 * map §38, §40 Users).
 *
 * ## Every one of these needs a reason, and the reason is the point
 *
 * `AdminReasonSchema` is 10–500 characters and the API returns 400 without one.
 * That is not form ceremony: `admin_audit` is append-only and an entry reading
 * "banned, no reason given" is an entry that cannot answer an appeal. The four
 * verbs are also deliberately four — `unban` reverses a ban and `reinstate`
 * lifts a suspension, and a log that called both "reinstate" would make the
 * appeal impossible to reconstruct.
 *
 * ## Impersonation is a real session, with no refresh token
 *
 * `POST /admin/users/:id/impersonation` mints a `user_sessions` row carrying
 * `imp`/`act` claims and **no refresh token**, so it expires and cannot be
 * renewed. It refuses an internal-role holder outright, and the session it
 * produces reaches no gated route — which is why `can()` in `lib/operator.ts`
 * returns false for the whole of an impersonated session rather than trusting
 * the grants.
 *
 * ## The console adopts it, and the banner is the whole of what it can then do
 *
 * `adoptImpersonation` writes the minted access token into this browser's
 * `HttpOnly` cookie and leaves the operator's refresh cookie — which lives at
 * `Path=/api/auth` and is not part of the impersonation — untouched. From that
 * point `GET /me/roles` answers `internal: false` with `impersonatedBy` set,
 * so the layout renders the banner and the single button that ends it, and
 * nothing else. That is not a limitation to work around: an impersonated
 * session genuinely cannot reach a gated route, and a console that kept drawing
 * its controls would be offering buttons that all answer 403.
 *
 * Ending it revokes the session and refreshes the operator's own back into
 * place with the cookie that was never removed. See
 * `lib/server/session.ts`.
 *
 * ## The token never reaches the browser's JavaScript
 *
 * This action returns the **banner** and not `ImpersonationSession`. Returning
 * the API's shape would put an access token — one that acts as somebody else —
 * into the value a Client Component receives from `useActionState`, which is
 * precisely what the `HttpOnly` cookie exists to prevent.
 */

import { revalidatePath } from 'next/cache';
import {
  AdminReasonSchema,
  UserStatusActionSchema,
  type ImpersonationBanner,
  type ImpersonationSession,
  type UserStatusAction,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { adoptImpersonation } from '@/lib/server/session';

const StatusFormSchema = z.object({
  userId: z.uuid(),
  action: UserStatusActionSchema,
  reason: AdminReasonSchema,
});

export interface StatusResult {
  readonly userId: string;
  readonly action: UserStatusAction;
}

/**
 * Suspend, ban, unban or reinstate an account.
 *
 * The permission asked for is `permission.user.suspend`, which is what
 * `AdminUsersController` names on the route — one permission covers all four
 * verbs there, and asking for a different one here would draw a control the API
 * then refuses.
 */
export async function changeUserStatusAction(
  _previous: ActionResult<StatusResult> | undefined,
  form: FormData,
): Promise<ActionResult<StatusResult>> {
  const guard = await authorise(form, 'permission.user.suspend');
  if (!guard.ok) return guard;

  const parsed = StatusFormSchema.safeParse({
    userId: form.get('userId'),
    action: form.get('action'),
    reason: form.get('reason'),
  });
  if (!parsed.success) {
    return fromZod(
      parsed.error,
      'That change needs a reason of at least ten characters — it is what an appeal is answered from.',
    );
  }

  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/users/${encodeURIComponent(parsed.data.userId)}/status`,
      body: { action: parsed.data.action, reason: parsed.data.reason },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(`/users/${parsed.data.userId}`);
    return success({ userId: parsed.data.userId, action: parsed.data.action });
  } catch (error) {
    return apiFailure(error, 'That account could not be changed.');
  }
}

const ImpersonateFormSchema = z.object({ userId: z.uuid(), reason: AdminReasonSchema });

/** Start an impersonation, adopt it into this browser, and return the banner. */
export async function impersonateAction(
  _previous: ActionResult<ImpersonationBanner> | undefined,
  form: FormData,
): Promise<ActionResult<ImpersonationBanner>> {
  const guard = await authorise(form, 'permission.user.impersonate');
  if (!guard.ok) return guard;

  const parsed = ImpersonateFormSchema.safeParse({
    userId: form.get('userId'),
    reason: form.get('reason'),
  });
  if (!parsed.success) {
    return fromZod(
      parsed.error,
      'Impersonation needs a reason of at least ten characters. It is recorded against your name.',
    );
  }

  if (parsed.data.userId === guard.auth.actorId) {
    // The API would refuse this too; saying so here avoids an audit row for an
    // attempt that was a misclick.
    return failure('You cannot impersonate your own account.');
  }

  try {
    const session = await apiFetch<ImpersonationSession>({
      method: 'POST',
      path: `/admin/users/${encodeURIComponent(parsed.data.userId)}/impersonation`,
      body: { reason: parsed.data.reason },
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    // Straight into the `HttpOnly` cookie; the banner is all that comes back.
    await adoptImpersonation(session.tokens);
    revalidatePath('/', 'layout');

    return success(session.banner);
  } catch (error) {
    return apiFailure(error, 'That impersonation could not be started.');
  }
}

/** An API refusal as a failure the form can render. */
function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
