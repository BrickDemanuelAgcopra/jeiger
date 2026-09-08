/**
 * `@Requires('event.create.date')` — the PDD §6 pipeline as a Nest guard
 * (`PLAN-2`).
 *
 * > "Implemented as a NestJS guard (`@Requires('event.create.date')`) on
 * > controllers and as a client SDK call that returns the same `Decision` for
 * > UI gating (show upgrade prompt vs hide)."
 *
 * Both halves are the same resolver, which is the only reason they can be
 * relied on to agree. CLAUDE.md makes this mandatory rather than optional:
 * "every mutating endpoint gets `@Requires('<feature.key>')`".
 *
 * ## The refusal carries the reason
 *
 * A denial is a 403 whose envelope carries `details: {reason, upgradePath?,
 * resetsAt?}`, because a client that only learns "forbidden" cannot tell an
 * upgrade prompt from a hidden control — which is the distinction PDD §6 exists
 * to make. `AllExceptionsFilter` lifts everything beyond Nest's own keys into
 * `details`, so throwing the object below is all that is needed.
 *
 * This is the opposite of `RolesGuard`, whose refusal deliberately names
 * nothing, and the difference is worth stating: an admin route's refusal is a
 * map of the internal surface to somebody who should not have one, while a
 * consumer's `plan` denial is a thing the product *wants* to tell them.
 *
 * ## It consumes, and that is why there is an interceptor
 *
 * Step 6 spends an allowance, and it has to happen before the handler runs or
 * two concurrent requests both see one SuperSwipe left. So the guard records
 * what it spent on the request object and `EntitlementInterceptor` — attached
 * by the same decorator — releases it if the handler throws. A guard alone
 * would charge people for requests that failed.
 *
 * ## Attachment
 *
 * The decorator attaches guard and interceptor together, so it is impossible to
 * gate a route without also arranging the compensation. The `Decision` is put
 * on the request under a symbol and read by `@Entitlement()`, so a handler that
 * needs the remaining allowance — to put it in its own response body — does not
 * resolve it a second time.
 */

import {
  ForbiddenException,
  Injectable,
  Logger,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Decision, FeatureKey } from '@jeiger/contracts';

import type { QuotaRequest } from '../quota/quota.service.js';
import { buildEntitlementContext, type EntitlementRequest } from './entitlement-context.js';
import { EntitlementResolver } from './entitlement-resolver.service.js';

/** Where `@Requires()` writes the key it is gating on. */
export const REQUIRES_KEY = 'jeiger:requires';

/** Where the resolved allow-decision lives for the duration of the request. */
export const ENTITLEMENT_DECISION = Symbol.for('jeiger:entitlement:decision');

/** Where the quota receipt lives, so the interceptor can release it. */
export const ENTITLEMENT_CONSUMED = Symbol.for('jeiger:entitlement:consumed');

/** The slice of the request this guard reads and writes. */
export interface GatedRequest extends EntitlementRequest {
  [ENTITLEMENT_DECISION]?: Decision;
  [ENTITLEMENT_CONSUMED]?: QuotaRequest;
}

@Injectable()
export class RequiresGuard implements CanActivate {
  private readonly logger = new Logger(RequiresGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly resolver: EntitlementResolver,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const featureKey = this.reflector.getAllAndOverride<FeatureKey>(REQUIRES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Nothing declared means nothing to check. The guard is attached by the
    // decorator, but a class-level `@Requires()` puts it on every handler of
    // that controller — including any a later prompt adds with a key of its own.
    if (featureKey === undefined) return true;

    const request = context.switchToHttp().getRequest<GatedRequest>();

    // Already resolved on this request: a controller marked `@Requires()` whose
    // handler carries its own attaches the guard twice, and Nest concatenates
    // the two lists rather than deduplicating them. Without this the second run
    // would consume a *second* unit of the allowance for one request — the same
    // double-attachment `RolesGuard` memoises for, with a worse consequence.
    if (request[ENTITLEMENT_DECISION] !== undefined) return true;

    const { decision, consumed } = await this.resolver.decide(
      buildEntitlementContext(request),
      featureKey,
      { consume: true },
    );

    if (!decision.allowed) {
      this.logger.debug?.(`${featureKey} refused: ${decision.reason}`);
      throw new ForbiddenException({
        message: 'You do not have access to this capability.',
        reason: decision.reason,
        ...(decision.upgradePath === undefined ? {} : { upgradePath: decision.upgradePath }),
        ...(decision.resetsAt === undefined ? {} : { resetsAt: decision.resetsAt }),
      });
    }

    request[ENTITLEMENT_DECISION] = decision;
    if (consumed !== undefined) request[ENTITLEMENT_CONSUMED] = consumed;
    return true;
  }
}
