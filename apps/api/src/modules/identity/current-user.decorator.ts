/**
 * `@CurrentUser()` — the authenticated principal, as a handler parameter.
 *
 * `JwtAuthGuard` has already run and already refused the request if there is no
 * valid token, so by the time a handler executes `request.user` is populated or
 * the handler was never reached. The throw below is therefore not the
 * authentication check — it is what keeps the parameter's type a `Principal`
 * rather than a `Principal | undefined` that every handler would have to
 * narrow, and a loud failure if a route is ever added with `@Public()` *and*
 * `@CurrentUser()`, which is a combination that cannot be satisfied.
 *
 * `@CurrentUser('id')` returns one field, for the common case.
 */

import { UnauthorizedException, createParamDecorator, type ExecutionContext } from '@nestjs/common';

import type { Principal } from './identity.types.js';

/** The request shape the guard produces. */
export interface RequestWithPrincipal {
  user?: Principal;
}

export const CurrentUser = createParamDecorator(
  <Key extends keyof Principal>(
    field: Key | undefined,
    context: ExecutionContext,
  ): Principal | Principal[Key] => {
    const request = context.switchToHttp().getRequest<RequestWithPrincipal>();
    const principal = request.user;

    if (principal === undefined) {
      throw new UnauthorizedException('Authentication is required.');
    }

    return field === undefined ? principal : principal[field];
  },
);
