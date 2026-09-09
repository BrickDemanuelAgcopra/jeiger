/**
 * Attach `request.ageYears`, so PDD §6 step 2 can enforce an age band.
 *
 * `EntitlementRequest.ageYears` is documented as "attached by P18 once a
 * birthdate is stored", and `buildEntitlementContext` reads it off the request.
 * Nothing wrote it until now, so every `eligibility_rules` row with a
 * `minAgeYears` denied everybody — correctly (an unknown age fails closed) and
 * uselessly.
 *
 * **It is a guard, not middleware, and the position matters.** Middleware runs
 * before guards, so `request.user` does not exist yet — `GeoContextMiddleware`
 * can write `request.geo` from headers because a country needs no account, and
 * an age needs one. So this is an `APP_GUARD` declared *after* `JwtAuthGuard`
 * and *before* anything gated: Nest runs global guards in declaration order,
 * and a route's own `RequiresGuard` runs after all of them.
 *
 * **It never refuses.** It returns `true` unconditionally, including when the
 * lookup fails: refusing here would turn a cache blip into a 403 on routes that
 * have no age rule at all. What it does on failure is leave `ageYears` absent,
 * which the eligibility evaluator already treats as "cannot satisfy an age
 * band" — the denial happens in the step that is actually asking the question,
 * with a reason a client can render.
 *
 * **An anonymous request is skipped entirely.** `can()` answers for logged-out
 * visitors, and they have no birthdate by construction; querying for one would
 * be a round trip per unauthenticated page view.
 */

import { Injectable, Logger, type CanActivate, type ExecutionContext } from '@nestjs/common';

import type { Principal } from '../../identity/identity.types.js';
import { ProfileAgeService } from './profile-age.service.js';

/** The slice of the request this guard reads and writes. */
interface AgeAwareRequest {
  user?: Pick<Principal, 'id'>;
  ageYears?: number;
}

@Injectable()
export class ProfileAgeGuard implements CanActivate {
  private readonly logger = new Logger(ProfileAgeGuard.name);

  constructor(private readonly age: ProfileAgeService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    // Only HTTP. A Colyseus room or a BullMQ job has no request to decorate,
    // and `switchToHttp()` on one would hand back an empty object.
    if (context.getType() !== 'http') return true;

    const request = context.switchToHttp().getRequest<AgeAwareRequest>();
    const userId = request.user?.id;
    if (userId === undefined) return true;

    try {
      const years = await this.age.ageYearsOf(userId);
      if (years !== undefined) request.ageYears = years;
    } catch (error) {
      // Left absent, which every age rule reads as a denial. Logged at `warn`
      // rather than `error`: the pipeline's answer is still safe, and the cost
      // is a capability refused for the length of an outage.
      this.logger.warn(
        `could not resolve the age of ${userId}; age rules will deny: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    return true;
  }
}
