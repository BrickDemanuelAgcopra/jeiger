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
 *
 * ## One route may gate on one of several keys, chosen from the request
 *
 * P23 added the second form, `@Requires({ anyOf, select })`, for exactly one
 * shape of route: `POST /events/drafts` takes `{ fromProductId, type }` and
 * `HOME-3`'s menu offers *Meetup Event* and *Date Event*, which are
 * `event.create.meetup` and `event.create.date` — two different capabilities,
 * two different plans, and for the Date one, Date Mode. A single static key
 * cannot say that, and the alternatives were worse: two routes would deviate
 * from the body PDD §7 step 5 writes and split a surface P43 inherits, and
 * calling `can()` inside the service would put the pipeline somewhere
 * CLAUDE.md's "every mutating endpoint gets `@Requires`" cannot see it.
 *
 * The selector narrows what a *route* gates on; it never widens it. `anyOf` is
 * validated at decoration time exactly as a single key is, and a `select` that
 * returns something outside it is a programming error — reported as one, not
 * as a 403, because a 403 would read as "this user may not" when the truth is
 * "this route is broken".
 */

import {
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { isFeatureKey, type Decision, type FeatureKey } from '@jeiger/contracts';

import { RbacService } from '../../config/rbac/rbac.service.js';
import { RolesGuard } from '../../config/rbac/roles.guard.js';
import type { QuotaRequest } from '../quota/quota.service.js';
import { buildEntitlementContext, type EntitlementRequest } from './entitlement-context.js';
import { EntitlementResolver } from './entitlement-resolver.service.js';

/** Where `@Requires()` writes the key — or the selector — it is gating on. */
export const REQUIRES_KEY = 'jeiger:requires';

/**
 * A route whose feature key depends on what was asked for.
 *
 * `anyOf` is the closed set the route may ever gate on: the decorator validates
 * every member against the catalogue, the OpenAPI description lists them, and
 * P35's route sweep sees them exactly as it sees a single key. `select` picks
 * one from the request.
 */
export interface RequiresSelector {
  readonly anyOf: readonly FeatureKey[];
  readonly select: (request: SelectableRequest) => FeatureKey;
}

/**
 * What a selector may read.
 *
 * The parsed body and params, and nothing else. Deliberately not the whole
 * request: a selector is a tiny pure function that maps "what is being created"
 * onto "which capability that is", and one that could reach `request.user`
 * would be a second, invisible authorization decision beside the pipeline's.
 */
export interface SelectableRequest {
  readonly body?: unknown;
  readonly params?: unknown;
}

/** Narrow the metadata without trusting its shape — it is read back through `Reflector`. */
function isSelector(value: unknown): value is RequiresSelector {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as RequiresSelector).anyOf) &&
    typeof (value as RequiresSelector).select === 'function'
  );
}

/** Where the resolved allow-decision lives for the duration of the request. */
export const ENTITLEMENT_DECISION = Symbol.for('jeiger:entitlement:decision');

/** Where the quota receipt lives, so the interceptor can release it. */
export const ENTITLEMENT_CONSUMED = Symbol.for('jeiger:entitlement:consumed');

/** The slice of the request this guard reads and writes. */
export interface GatedRequest extends EntitlementRequest, SelectableRequest {
  [ENTITLEMENT_DECISION]?: Decision;
  [ENTITLEMENT_CONSUMED]?: QuotaRequest;
}

@Injectable()
export class RequiresGuard implements CanActivate {
  private readonly logger = new Logger(RequiresGuard.name);

  /**
   * @param rbac For the scoped role check that must precede a plan-holder
   * decision (ADR-176). `@Optional()` so the tests that build this guard with
   * two arguments still can; without it, a decision the holder would answer is
   * refused rather than taken unchecked.
   */
  constructor(
    private readonly reflector: Reflector,
    private readonly resolver: EntitlementResolver,
    @Optional() private readonly rbac?: RbacService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const gate = this.reflector.getAllAndOverride<FeatureKey | RequiresSelector>(REQUIRES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Nothing declared means nothing to check. The guard is attached by the
    // decorator, but a class-level `@Requires()` puts it on every handler of
    // that controller — including any a later prompt adds with a key of its own.
    if (gate === undefined) return true;

    const request = context.switchToHttp().getRequest<GatedRequest>();
    const featureKey = isSelector(gate) ? resolveSelected(gate, request) : gate;

    // Already resolved on this request: a controller marked `@Requires()` whose
    // handler carries its own attaches the guard twice, and Nest concatenates
    // the two lists rather than deduplicating them. Without this the second run
    // would consume a *second* unit of the allowance for one request — the same
    // double-attachment `RolesGuard` memoises for, with a worse consequence.
    if (request[ENTITLEMENT_DECISION] !== undefined) return true;

    const entitlementContext = buildEntitlementContext(request);

    /*
     * ADR-176: when the pipeline is about to read the business owner's plans,
     * whether *this caller* may act for the business is decided first. The
     * route's `@RequiresPermission(…, { scopeParam })` attaches `RolesGuard` at
     * the method too, and on most routes it sits above `@Requires()`, which
     * makes Nest run it *after* this guard. Running it here puts the scoped
     * check first on every route, whatever the decorator order; `RolesGuard`
     * memoises its verdict, so its own run afterwards is free. A refusal throws
     * its own 403, before any plan or quota is read.
     */
    if (
      request.planHolder !== undefined &&
      (await this.resolver.usesPlanHolder(entitlementContext, featureKey))
    ) {
      if (this.rbac === undefined) {
        throw new ForbiddenException({
          message: 'You do not have access to this capability.',
          reason: 'role',
        });
      }
      await new RolesGuard(this.reflector, this.rbac).canActivate(context);
    }

    const { decision, consumed } = await this.resolver.decide(entitlementContext, featureKey, {
      consume: true,
    });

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

/**
 * Run a selector and hold it to its own declaration.
 *
 * A selector that answers outside `anyOf` — or answers something that is not a
 * catalogued key at all — is a bug in the route, and it throws. Refusing with a
 * 403 instead would tell a user they lack a capability when the truth is that
 * nobody can reach this handler, which is the failure mode `@Requires`'
 * decoration-time key check already exists to prevent.
 */
function resolveSelected(selector: RequiresSelector, request: SelectableRequest): FeatureKey {
  const chosen = selector.select(request);

  if (!isFeatureKey(chosen) || !selector.anyOf.includes(chosen)) {
    throw new Error(
      `@Requires: the selector chose "${String(chosen)}", which is not one of ` +
        `${selector.anyOf.join(', ')}.`,
    );
  }
  return chosen;
}
