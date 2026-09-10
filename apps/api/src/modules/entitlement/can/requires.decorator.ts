/**
 * `@Requires('<feature.key>')` — the decorator CLAUDE.md requires on every
 * mutating endpoint (`PLAN-2`, PDD §6).
 *
 * One decorator attaches three things, and bundling them is the point:
 *
 * - `RequiresGuard`, which runs the six-step pipeline and refuses with the
 *   reason;
 * - `EntitlementInterceptor`, which releases a consumed quota when the handler
 *   throws and reports what is left on success — a route that had the guard
 *   without it would charge people for failed requests;
 * - the 403 response schema, so the OpenAPI document says what a refusal looks
 *   like rather than leaving every client to discover `details.reason` by
 *   experiment.
 *
 * **The key is checked at decoration time.** A typo would otherwise produce a
 * route gated by a capability nobody can hold — which reads as "locked down"
 * and is in fact "unreachable" — and the failure would surface as a mysterious
 * 403 in staging rather than as a stack trace at boot. This is the same
 * argument `@RequiresPermission` makes for validating a permission key, and it
 * is the reason both fail loudly.
 *
 * ## The second form: one route, one of several keys
 *
 * `@Requires({ anyOf, select })` gates a route whose capability depends on what
 * the caller is creating. P23 added it for `POST /events/drafts`, which takes
 * `{ fromProductId, type: meetup|date }` — `HOME-3`'s Create Event dropdown —
 * and must resolve `event.create.meetup` or `event.create.date` accordingly.
 *
 * It changes nothing about the pipeline: the guard still runs all six steps
 * once, on one key, and consumes once. What it changes is *which* key, and
 * every key it may choose is validated here, at decoration time, exactly as a
 * single one is. A route can therefore never gate on something uncatalogued,
 * and P35's sweep over the shipped router sees the same metadata it always did.
 *
 * Use it only where the capability genuinely differs by request. Two unrelated
 * capabilities on one route is a route that should be two.
 */

import { SetMetadata, UseGuards, UseInterceptors, applyDecorators } from '@nestjs/common';
import { ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { isFeatureKey, type FeatureKey } from '@jeiger/contracts';

import { EntitlementInterceptor } from './entitlement.interceptor.js';
import { REQUIRES_KEY, RequiresGuard, type RequiresSelector } from './requires.guard.js';

const FORBIDDEN_DESCRIPTION =
  'The PDD §6 pipeline refused. `details.reason` is one of flag | geo | mode | plan | ' +
  'role | quota; a `plan` refusal may carry `details.upgradePath` and a `quota` refusal ' +
  '`details.resetsAt`. A client renders plan and quota as an upgrade prompt and the other ' +
  'four as a hidden control.';

export const Requires = (gate: FeatureKey | RequiresSelector): MethodDecorator & ClassDecorator => {
  const keys = typeof gate === 'string' ? [gate] : gate.anyOf;

  if (keys.length === 0) {
    throw new Error('@Requires: a selector must name at least one feature key.');
  }
  for (const key of keys) {
    if (!isFeatureKey(key)) {
      throw new Error(`@Requires: "${String(key)}" is not a catalogued feature key.`);
    }
  }

  return applyDecorators(
    SetMetadata(REQUIRES_KEY, gate),
    UseGuards(RequiresGuard),
    UseInterceptors(EntitlementInterceptor),
    ApiUnauthorizedResponse({ description: 'No or invalid access token.' }),
    ApiForbiddenResponse({
      description:
        keys.length === 1
          ? FORBIDDEN_DESCRIPTION
          : // Name them, so the published schema says which capability a client
            // is being refused rather than leaving it to infer one from a body
            // it has already sent.
            `${FORBIDDEN_DESCRIPTION} This route resolves one of: ${keys.join(', ')}.`,
    }),
  );
};
