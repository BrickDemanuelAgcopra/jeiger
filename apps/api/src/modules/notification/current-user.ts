/**
 * Who is asking — the `/me/*` equivalent of `admin-flags.controller.ts`'s
 * `actorId()`.
 *
 * Nothing populates `request.user` until P10 authenticates, so this returns
 * `undefined` today and every `/me/*` route answers 401. That is the same
 * posture `JwtAuthGuard` took in P04 and `AdminGuard` in P07: a route that will
 * need an identity is written closed now, because the alternative is auditing
 * every controller added in between.
 *
 * The global `JwtAuthGuard` already rejects an unauthenticated request before a
 * handler runs, so the throw below is a belt-and-braces second answer rather
 * than the only one — and it is what keeps the handler's type honest, since
 * `currentUserId` returns a `string` rather than a `string | undefined` every
 * caller would have to narrow.
 *
 * Written as one named function so the line P10 changes is obvious.
 */

import { UnauthorizedException } from '@nestjs/common';

/** The slice of the request this reads. P10 puts the real shape here. */
export interface RequestWithUser {
  user?: { id?: string } | undefined;
}

/** The authenticated user's id, or `undefined` when there is none. */
export function optionalUserId(request: RequestWithUser): string | undefined {
  const id = request.user?.id;
  return typeof id === 'string' && id.length > 0 ? id : undefined;
}

/**
 * The authenticated user's id.
 *
 * @throws {UnauthorizedException} when the request carries no identity.
 */
export function currentUserId(request: RequestWithUser): string {
  const id = optionalUserId(request);
  if (id === undefined) throw new UnauthorizedException('Authentication is required.');
  return id;
}
