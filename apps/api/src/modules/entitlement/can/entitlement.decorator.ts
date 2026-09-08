/**
 * `@Entitlement()` — the `Decision` the guard already resolved, as a handler
 * parameter.
 *
 * A handler behind `@Requires()` sometimes needs to know *how much is left* —
 * a swipe endpoint returning "2 SuperSwipes remaining" in its own body, rather
 * than leaving the client to read a header. Without this it would resolve the
 * capability a second time, which is both a wasted round trip and, for a
 * `quota` key, a second consume.
 *
 * The throw is not an authorization check — `RequiresGuard` has already refused
 * the request if the pipeline said no. It is what keeps the parameter's type a
 * `Decision` rather than a `Decision | undefined` every handler would narrow,
 * and a loud failure if the decorator is ever used on a route with no
 * `@Requires()`, which is a combination that cannot be satisfied. The same
 * arrangement `@CurrentUser()` uses.
 */

import {
  InternalServerErrorException,
  createParamDecorator,
  type ExecutionContext,
} from '@nestjs/common';
import type { Decision } from '@jeiger/contracts';

import { ENTITLEMENT_DECISION, type GatedRequest } from './requires.guard.js';

export const Entitlement = createParamDecorator(
  (_data: unknown, context: ExecutionContext): Decision => {
    const request = context.switchToHttp().getRequest<GatedRequest>();
    const decision = request[ENTITLEMENT_DECISION];

    if (decision === undefined) {
      throw new InternalServerErrorException(
        '@Entitlement() was used on a route with no @Requires(), so there is no decision to read.',
      );
    }
    return decision;
  },
);
