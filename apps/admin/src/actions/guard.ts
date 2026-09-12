import 'server-only';

/**
 * The first three of P28's four steps, in one place.
 *
 * Every Server Action in this console does the same four things:
 *
 * 1. **CSRF** — `assertSameOrigin` and `assertCsrf`, independently.
 * 2. **A shared schema** — the same zod schema `apps/api` validates with.
 * 3. **An auth check inside the action** — a Server Action is a public POST
 *    endpoint, and the fact that its only caller sits on a gated page protects
 *    nothing at all.
 * 4. **The API call**, which re-runs `@AdminOnly()` and `@RequiresPermission()`.
 *
 * Steps 1 and 3 are identical everywhere, so they live here and each action
 * does step 2 and step 4 for itself. Factoring them out is not only brevity:
 * six copies of a CSRF check is how the seventh ends up without one.
 *
 * ## Step 3 asks for the permission, not for a role
 *
 * {@link authorise} takes the permission the API will demand and refuses
 * without it. That is **not** the authorisation — the API re-asks, at a scope
 * this app cannot see — it is what turns a Read-only Auditor's forced submit
 * into an honest message instead of a 403 from a fetch nobody is watching.
 *
 * ## `server-only`, emphatically not `'use server'`
 *
 * Every export of a `'use server'` module becomes an RPC endpoint the browser
 * may call. {@link authorise} returns the operator's **access token**, so
 * marking this file `'use server'` would publish a route that hands a token to
 * anyone who asks — the exact thing the `HttpOnly` cookie exists to prevent.
 *
 * `import 'server-only'` is the opposite directive and the right one: this is a
 * helper the actions import, and a Client Component that imported it would fail
 * the build.
 */

import type { PermissionKey } from '@jeiger/contracts';

import { can } from '@/lib/operator';
import { failure, type ActionFailure } from '@/actions/action-result';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { currentSession } from '@/lib/server/roles';
import { accessToken } from '@/lib/server/session';

/** What an action needs once the guard has passed: the token to call with. */
export interface Authorised {
  readonly token: string;
  /** The operator's own id, for an action that records who did something. */
  readonly actorId: string;
}

export type GuardResult = { readonly ok: true; readonly auth: Authorised } | ActionFailure;

/**
 * Steps 1 and 3, for one action.
 *
 * @param form the submitted `FormData`, which must carry the hidden CSRF field.
 * @param permission the permission the API route demands.
 */
export async function authorise(form: FormData, permission: PermissionKey): Promise<GuardResult> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Your session has ended. Sign in again.', { code: 'unauthenticated' });
  }

  /*
   * The session is re-read rather than trusted from the page that rendered the
   * form. `RbacService` answers from a 60-second Redis cache, so this is cheap
   * — and a role revoked while somebody had a form open must not still work
   * when they press the button.
   */
  const session = await currentSession();
  if (session === undefined) {
    return failure('Your session has ended. Sign in again.', { code: 'unauthenticated' });
  }

  if (!session.internal) {
    return failure('This console is for internal roles only.', { code: 'forbidden' });
  }

  if (!can(session, permission)) {
    return failure(
      session.impersonatedBy === null
        ? `You do not hold ${permission}, which this action requires.`
        : 'An impersonated session cannot change anything. End the impersonation first.',
      { code: 'forbidden' },
    );
  }

  return { ok: true, auth: { token, actorId: session.userId } };
}
