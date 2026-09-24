/**
 * `@CurrentUser()` — the authenticated principal, as a handler parameter.
 *
 * `JwtAuthGuard` has already run and already refused the request if there is no
 * valid token, so by the time a handler executes `request.user` is populated or
 * the handler was never reached. The throw below is therefore not the
 * authentication check — it is what keeps the parameter's type a `Principal`
 * rather than a `Principal | undefined` that every handler would have to
 * narrow.
 *
 * `@CurrentUser('id')` returns one field, for the common case.
 *
 * **It may not be used on a `@Public()` route.** A parameter decorator runs
 * before the handler, so the throw below happens to a visitor the route said
 * it would serve — a 401 on a page that is supposed to be readable logged out.
 * A public route that is *better* with a principal takes `@Req() request:
 * RequestWithPrincipal` and reads `request.user?.id ?? null`, which is
 * `RsvpSettingsController.read`'s arrangement. `test/public-routes.e2e.test.ts`
 * refuses the pairing across the shipped router, because it shipped once
 * (P86b's ticket price list, fixed at P86c) and nothing saw it: the unit tests
 * call the service and the contract sweep reads OpenAPI.
 */

import { UnauthorizedException, createParamDecorator, type ExecutionContext } from '@nestjs/common';

import type { Principal } from './identity.types.js';

/** The request shape the guard produces. */
export interface RequestWithPrincipal {
  user?: Principal;
}

/**
 * The factory itself, named and exported so a test can recognise it.
 *
 * `createParamDecorator` stores the factory on the controller's route-args
 * metadata, and identity is the only reliable way to tell one custom parameter
 * decorator from another — a sweep matching on a name or a source string would
 * pass the day somebody renamed either.
 */
export function currentUserFrom<Key extends keyof Principal>(
  field: Key | undefined,
  context: ExecutionContext,
): Principal | Principal[Key] {
  const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
  const principal = request.user;

  if (principal === undefined) {
    throw new UnauthorizedException('Authentication is required.');
  }

  return field === undefined ? principal : principal[field];
}

export const CurrentUser = createParamDecorator(currentUserFrom);
