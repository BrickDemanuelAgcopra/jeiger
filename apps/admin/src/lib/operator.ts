/**
 * Who is signed in to the console, and the one question a component is allowed
 * to ask about what they may do.
 *
 * In a neutral module rather than in `lib/server/*` because Client Components
 * take both as props. `import type` is erased under `verbatimModuleSyntax`, so
 * importing a type from a server module would work at runtime — but it would
 * leave a `'use client'` file textually importing a `server-only` one, which is
 * exactly the thing a reader has to stop and verify.
 *
 * ## The session *is* `MyRoles`
 *
 * `GET /me/roles` answers the caller's id, their role keys, the permissions the
 * catalogue derives from them, whether any of those roles is internal, and the
 * administrator impersonating them. That is the whole of what this console
 * needs to decide what to draw, so there is no second "current user" fetch and
 * no second shape to keep in step.
 *
 * `Operator` is separate and narrower: it is the *login* response, narrowed to
 * what may be rendered. `AuthSessionResponse` carries `user.email`, `user.phone`
 * and both tokens; none of those four appear below, and the gap between the two
 * types is the server/client boundary that `lib/server/session.ts`'s
 * `toOperator` is the only place to cross.
 */

import type { AuthSessionResponse, MyRoles, PermissionKey } from '@jeiger/contracts';

/** The login response, narrowed. Nothing here is a credential. */
export interface Operator {
  readonly id: string;
  readonly displayName: string | null;
  readonly userType: AuthSessionResponse['user']['userType'];
  readonly status: AuthSessionResponse['user']['status'];
}

/** What `GET /me/roles` says about the caller. The console's whole session. */
export type AdminSession = MyRoles;

/**
 * Whether this session holds a permission.
 *
 * **This is the only question the UI asks**, and it is asked about a
 * permission, never about a role. `rbac.ts` derives the Read-only Auditor as
 * every internal permission whose `mutating` flag is false, so a screen that
 * renders its editor behind `can(session, 'permission.config.edit')` is already
 * read-only for that role — and stays correct when a mutating permission is
 * added to the catalogue next year, with nobody revisiting this app.
 *
 * A component that branched on `roles.includes('readonly_auditor')` would be
 * the client-side equivalent of the plan conditional CLAUDE.md forbids: it
 * encodes today's matrix in a place the matrix cannot reach.
 *
 * ## It is not an authorisation
 *
 * It decides whether a control is *drawn*. The API decides whether the request
 * behind it is allowed, per request, with `@AdminOnly()` and
 * `@RequiresPermission()` — and it re-asks at a *scope*, which this flattened
 * list cannot express. A console's opinion about scope is not an authorisation
 * either, which is why every action goes back to the API to find out.
 */
export function can(session: AdminSession | undefined, permission: PermissionKey): boolean {
  if (session === undefined) return false;

  /*
   * An impersonated session holds nothing here, whatever its grants say.
   *
   * `ImpersonationService` refuses to impersonate an internal-role holder, and
   * an impersonated session cannot reach a gated route at all — so drawing a
   * control during one would be offering a button whose every press answers
   * 403. The banner explains why the controls are missing.
   */
  if (session.impersonatedBy !== null) return false;

  return session.permissions.includes(permission);
}

/** Whether this session may use the console at all. The layout's gate. */
export function isInternal(session: AdminSession | undefined): boolean {
  return session?.internal === true;
}

/**
 * A short, stable label for an operator with no profile.
 *
 * An internal role holder need not have a display name — staff accounts are
 * often created for a person rather than by one — so the header falls back to
 * the first segment of their id. It is not a secret (it is their own id) and it
 * is enough to tell two signed-in operators apart in a screenshot.
 */
export function operatorLabel(session: AdminSession): string {
  return session.userId.slice(0, 8);
}
