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
 */

import { SetMetadata, UseGuards, UseInterceptors, applyDecorators } from '@nestjs/common';
import { ApiForbiddenResponse, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { isFeatureKey, type FeatureKey } from '@jeiger/contracts';

import { EntitlementInterceptor } from './entitlement.interceptor.js';
import { REQUIRES_KEY, RequiresGuard } from './requires.guard.js';

export const Requires = (featureKey: FeatureKey): MethodDecorator & ClassDecorator => {
  if (!isFeatureKey(featureKey)) {
    throw new Error(`@Requires: "${featureKey}" is not a catalogued feature key.`);
  }

  return applyDecorators(
    SetMetadata(REQUIRES_KEY, featureKey),
    UseGuards(RequiresGuard),
    UseInterceptors(EntitlementInterceptor),
    ApiUnauthorizedResponse({ description: 'No or invalid access token.' }),
    ApiForbiddenResponse({
      description:
        'The PDD §6 pipeline refused. `details.reason` is one of flag | geo | mode | plan | ' +
        'role | quota; a `plan` refusal may carry `details.upgradePath` and a `quota` refusal ' +
        '`details.resetsAt`. A client renders plan and quota as an upgrade prompt and the other ' +
        'four as a hidden control.',
    }),
  );
};
